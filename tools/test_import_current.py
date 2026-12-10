"""Rehearse a full CURRENT workbook against synthetic legacy records."""

from contextlib import closing
import json
from pathlib import Path
import runpy
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]
IMPORTER = runpy.run_path(str(ROOT / "tools/import-current.py"))
WORKBOOK = Path(sys.argv.pop(1)).resolve() if __name__ == "__main__" and len(sys.argv) > 1 else None


def legacy_fixture(path, link_delete_target=False):
    migrations = ROOT / "live/migrations"
    with closing(sqlite3.connect(path)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        migrations = sorted(migrations.glob("*.sql"))
        for migration in migrations[:2]:
            db.executescript(migration.read_text(encoding="utf-8"))
        db.executescript("""
          INSERT INTO users(id,google_sub,email) VALUES('fixture-user','fixture-sub','player@example.invalid');
          INSERT INTO campaigns(id,name,active) VALUES('fixture-campaign','測試戰役',1);
          INSERT INTO access_grants(id,email,user_id,campaign_id,role)
            VALUES('fixture-grant','player@example.invalid','fixture-user','fixture-campaign','player');
          INSERT INTO site_owner VALUES(1,'fixture-user',1);
          INSERT INTO sessions VALUES('fixture-hash','fixture-user','fixture-csrf',10000);
          INSERT INTO characters(id,campaign_id,owner_email,owner_user_id,sheet,state)
            VALUES('fixture-character','fixture-campaign','player@example.invalid','fixture-user',
                   '{"Character Name":"測試","Class":"f14e9b2c","Beliefs":"e9ba87fb","Available Spell Slots":"4"}',
                   '{"hp":-3,"will":1,"temp":5,"wounds":[2],"inventory":"虛構背包","general":"私人測試"}');
          INSERT INTO session_notes(id,character_id,author_id,title,date,body)
            VALUES('fixture-note','fixture-character','fixture-user','測試','2026-12-07','虛構筆記');
        """)
        definitions = [
            ("class", "f14e9b2c", {"Class Name (Chinese)": "游俠", "Class Desc": "既有編輯"}),
            ("class", "15504fd2", {"Class Name (Chinese)": "本源道使（未開放）"}),
            ("school", "7493bdec", {
                "School Name (Chinese)": "翠映道", "Class": "15504fd2", "Main Spell": "a30a123a",
            }),
            ("spell", "a30a123a", {"Spell Name (Chinese)": "窺探光暈", "School": "7493bdec"}),
            ("spell", "49ecc86c", {"Spell Name (Chinese)": "震懾氣場", "School": "2ec108e4"}),
            ("spell", "d2cc3efe", {"Spell Name (Chinese)": "守護力場", "School": "89ef00a6"}),
            ("beliefs", "e9ba87fb", {"Name": "舊人本信念"}),
            ("weapon", "fixture-weapon", {"Weapon Name": "測試武器"}),
        ]
        db.executemany("INSERT INTO definitions(kind,id,payload) VALUES(?,?,?)", [
            (kind, key, json.dumps({"system_id": key, **payload}, ensure_ascii=False))
            for kind, key, payload in definitions
        ])
        db.execute("INSERT INTO character_weapons VALUES('fixture-character','fixture-weapon')")
        if link_delete_target:
            db.execute("INSERT INTO character_spells VALUES('fixture-character','49ecc86c')")
        db.commit()
        for migration in migrations[2:4]:
            db.executescript(migration.read_text(encoding="utf-8"))


@unittest.skipUnless(WORKBOOK, "Pass the v1.1 CURRENT workbook path")
class CurrentImportTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_stages_content_and_actions_twice_and_preserves_legacy_data(self):
        before, current, repeated = (self.root / name for name in ("old.sqlite", "new.sqlite", "repeat.sqlite"))
        legacy_fixture(before)
        original_bytes = before.read_bytes()
        report = IMPORTER["rehearse"](WORKBOOK, current, before, True)
        repeated_report = IMPORTER["rehearse"](WORKBOOK, repeated, current, True)
        self.assertEqual(before.read_bytes(), original_bytes)
        self.assertEqual(report["mode"], "staged")
        self.assertEqual(repeated_report["mode"], "verified_existing")
        self.assertEqual(report["actions"], 275)
        self.assertEqual(sum(report["content"].values()), 518)
        self.assertEqual(report["deleted_spell_ids_in_copy"], ["49ecc86c", "d2cc3efe"])
        self.assertEqual(repeated_report["deleted_spell_ids_in_copy"], [])
        with closing(sqlite3.connect(repeated)) as db:
            self.assertEqual(db.execute(
                "SELECT main_spell_id FROM catalog_schools WHERE id='7493bdec'"
            ).fetchone(), ("a30a123a",))
            self.assertEqual(db.execute(
                "SELECT name_zh FROM catalog_spells WHERE id='a30a123a'"
            ).fetchone(), ("窺探光暈",))
            self.assertEqual(db.execute(
                "SELECT selection_enabled FROM ruleset_availability WHERE definition_id='7493bdec'"
            ).fetchone(), (0,))
            self.assertEqual(db.execute(
                "SELECT description FROM catalog_classes WHERE id='f14e9b2c'"
            ).fetchone(), ("既有編輯",))
            self.assertEqual(db.execute(
                "SELECT json_extract(payload,'$.title_en') FROM ruleset_content WHERE content_id='2335050c'"
            ).fetchone(), ("Primordial Light",))
            self.assertEqual(db.execute(
                "SELECT COUNT(*) FROM ruleset_actions WHERE wp_cost=1 AND frequency_scope='per_long_rest'"
            ).fetchone(), (34,))
            self.assertEqual(db.execute(
                "SELECT quantity FROM character_weapons WHERE character_id='fixture-character'"
            ).fetchone(), (1,))
            self.assertEqual(db.execute("SELECT body FROM session_notes").fetchone(), ("虛構筆記",))
            self.assertEqual(db.execute(
                "SELECT COUNT(*) FROM normalization_legacy_definitions WHERE id IN ('49ecc86c','d2cc3efe')"
            ).fetchone(), (2,))

    def test_referenced_deletion_aborts_rehearsal_and_leaves_original_bytes(self):
        before, current = self.root / "old.sqlite", self.root / "new.sqlite"
        legacy_fixture(before, link_delete_target=True)
        original_bytes = before.read_bytes()
        with self.assertRaisesRegex(ValueError, "still has live references"):
            IMPORTER["rehearse"](WORKBOOK, current, before, True)
        self.assertFalse(current.exists())
        self.assertEqual(before.read_bytes(), original_bytes)

    def test_humanist_rehearsal_migrates_school_defaults_but_never_assigns_character_beliefs(self):
        before, current, repeated = (self.root / f"{name}.sqlite" for name in ("old", "new", "repeat"))
        legacy_fixture(before)
        plan = IMPORTER["PLAN"]
        _, source = plan["read_workbook"](WORKBOOK)
        targets = {r["school_id"]: r["belief_id"] for r in source["學派目錄"]
                   if r["belief_id"] in plan["NEW_BELIEFS"]}
        self.assertEqual(len(targets), 13)
        with closing(sqlite3.connect(before)) as db, db:
            db.executemany("INSERT INTO definitions(kind,id,payload) VALUES('school',?,?)", [
                (key, json.dumps({"system_id": key, "Belief": "e9ba87fb", "Desc": "保留既有描述"}))
                for key in targets
            ])
            db.execute("UPDATE characters SET sheet=json_set(sheet,'$.School',?)", (next(iter(targets)),))
        original_bytes = before.read_bytes()
        report = IMPORTER["rehearse"](WORKBOOK, current, before, rehearse_beliefs=True)
        changes = report["belief_changes_in_copy"]
        self.assertEqual(set(changes["inserted_ids"]), plan["NEW_BELIEFS"])
        self.assertEqual(set(changes["updated_school_ids"]), set(targets))
        self.assertTrue(changes["legacy_archived"])
        self.assertEqual(report["belief_review"]["legacy_holders"], 1)
        again = IMPORTER["rehearse"](WORKBOOK, repeated, current, rehearse_beliefs=True)
        self.assertEqual(again["belief_changes_in_copy"], {
            "inserted_ids": [], "updated_school_ids": [], "legacy_archived": False,
        })
        self.assertEqual(before.read_bytes(), original_bytes)
        with closing(sqlite3.connect(repeated)) as db:
            self.assertEqual(dict(db.execute(
                "SELECT id,belief_id FROM catalog_schools WHERE description='保留既有描述'"
            )), targets)
            self.assertEqual(db.execute("SELECT belief_id FROM character_beliefs").fetchall(), [("e9ba87fb",)])
            self.assertEqual(db.execute("""
                SELECT archived,json_extract(payload,'$.Name')
                FROM definitions WHERE kind='beliefs' AND id='e9ba87fb'
            """).fetchone(), (1, "舊人本信念"))
            self.assertEqual(db.execute("""
                SELECT COUNT(*) FROM definitions WHERE kind='beliefs' AND json_extract(payload,'$.Manifestation')<>''
            """).fetchone(), (4,))

    def test_humanist_rehearsal_rejects_occupied_new_id(self):
        before, current = (self.root / f"{name}.sqlite" for name in ("old", "new"))
        legacy_fixture(before)
        with closing(sqlite3.connect(before)) as db, db:
            db.execute("INSERT INTO definitions(kind,id,payload) VALUES('weapon','04dba4ed','{}')")
        original_bytes = before.read_bytes()
        with self.assertRaisesRegex(ValueError, "occupied humanist belief ID"):
            IMPORTER["rehearse"](WORKBOOK, current, before, rehearse_beliefs=True)
        self.assertFalse(current.exists())
        self.assertEqual(before.read_bytes(), original_bytes)

    def test_info_adoption_publishes_current_and_preserves_edited_and_archived_pages(self):
        before, current, repeated = (self.root / f"{name}.sqlite" for name in ("old", "new", "repeat"))
        legacy_fixture(before)
        with closing(sqlite3.connect(before)) as db, db:
            db.execute("UPDATE archive_info SET content='擁有者已修改',version=3 WHERE id='17512122'")
            db.execute("UPDATE archive_info SET archived=1,version=2 WHERE id='ee4320ee'")
        original_bytes = before.read_bytes()
        first = IMPORTER["rehearse"](WORKBOOK, current, before, rehearse_info=True)
        statuses = {entry["id"]: entry["status"] for entry in first["info_review"]}
        self.assertEqual(statuses["17512122"], "conflict")
        self.assertEqual(statuses["ee4320ee"], "archived")
        self.assertEqual(list(statuses.values()).count("update"), 8)
        self.assertEqual(list(statuses.values()).count("insert"), 18)
        self.assertEqual(len(first["info_changes_in_copy"]["linked_ids"]), 26)
        self.assertEqual(before.read_bytes(), original_bytes)
        second = IMPORTER["rehearse"](WORKBOOK, repeated, current, rehearse_info=True)
        self.assertEqual(second["info_changes_in_copy"], {"published_ids": [], "linked_ids": []})
        with closing(sqlite3.connect(repeated)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM archive_info").fetchone(), (28,))
            self.assertEqual(db.execute(
                "SELECT content,version FROM archive_info WHERE id='17512122'"
            ).fetchone(), ("擁有者已修改", 3))
            self.assertEqual(db.execute(
                "SELECT archived,version FROM archive_info WHERE id='ee4320ee'"
            ).fetchone(), (1, 2))
            self.assertEqual(db.execute(
                "SELECT COUNT(*) FROM archive_info_ruleset WHERE info_id IN ('17512122','ee4320ee')"
            ).fetchone(), (0,))

    def test_existing_output_is_never_overwritten(self):
        current = self.root / "old.sqlite"
        legacy_fixture(current)
        unchanged = current.read_bytes()
        with self.assertRaises(FileExistsError):
            IMPORTER["rehearse"](WORKBOOK, current)
        self.assertEqual(current.read_bytes(), unchanged)

    def test_reviewed_spell_additions_preserve_existing_definitions_and_can_be_repeated(self):
        before, current, repeated = (self.root / f"{name}.sqlite" for name in ("old", "new", "repeat"))
        legacy_fixture(before)
        with closing(sqlite3.connect(before)) as db, db:
            for class_id, class_name, school_id in (
                ("e6ce0897", "匠理士", "2ec108e4"), ("0256f63b", "野戰兵", "89ef00a6"),
            ):
                db.executemany("INSERT INTO definitions(kind,id,payload) VALUES(?,?,?)", [
                    ("class", class_id, json.dumps({"system_id": class_id, "Class Name (Chinese)": class_name})),
                    ("school", school_id, json.dumps({"system_id": school_id, "Class": class_id,
                                                     "Belief": "e9ba87fb", "Desc": "既有編輯"})),
                ])
            db.execute("""
                INSERT INTO definitions(kind,id,payload) VALUES
                  ('school','5f8bf7c6','{"system_id":"5f8bf7c6","Main Spell":"b3b02202","Desc":"原有編輯"}'),
                  ('spell','b3b02202','{"system_id":"b3b02202","School":"5f8bf7c6"}'),
                  ('spell','e0ddf782','{"system_id":"e0ddf782","School":"5f8bf7c6"}')
            """)
        old_bytes = before.read_bytes()
        first = IMPORTER["rehearse"](WORKBOOK, current, before, rehearse_catalog=True)
        self.assertEqual(first["added_spell_ids_in_copy"], ["6f77b249", "b1cb79ed"])
        self.assertEqual(first["wood_school_key_in_copy"], "swapped")
        second = IMPORTER["rehearse"](WORKBOOK, repeated, current, rehearse_catalog=True)
        self.assertEqual(second["added_spell_ids_in_copy"], [])
        self.assertEqual(second["wood_school_key_in_copy"], "already_current")
        self.assertEqual(before.read_bytes(), old_bytes)
        with closing(sqlite3.connect(repeated)) as db:
            self.assertEqual(db.execute("""
                SELECT id,school_id,action_type,exclusive FROM catalog_spells
                WHERE id IN ('6f77b249','b1cb79ed') ORDER BY id
            """).fetchall(), [
                ("6f77b249", "89ef00a6", "Bonus Action", ""),
                ("b1cb79ed", "2ec108e4", "Bonus Action", "Exclusive"),
            ])
            self.assertEqual(db.execute("SELECT description FROM catalog_schools WHERE id='2ec108e4'").fetchone(),
                             ("既有編輯",))
            self.assertEqual(db.execute(
                "SELECT main_spell_id,description FROM catalog_schools WHERE id='5f8bf7c6'"
            ).fetchone(), ("e0ddf782", "原有編輯"))
        with closing(sqlite3.connect(before)) as db, db:
            db.execute("UPDATE characters SET sheet=json_set(sheet,'$.School','5f8bf7c6')")
        guarded = self.root / "occupied.sqlite"
        with self.assertRaisesRegex(ValueError, "Wood school is now in use"):
            IMPORTER["rehearse"](WORKBOOK, guarded, before, rehearse_catalog=True)
        self.assertFalse(guarded.exists())

    def test_catalog_additions_stop_when_a_required_school_is_missing(self):
        before, current = (self.root / f"{name}.sqlite" for name in ("old", "new"))
        legacy_fixture(before)
        with self.assertRaisesRegex(ValueError, "requires its existing school and class"):
            IMPORTER["rehearse"](WORKBOOK, current, before, rehearse_catalog=True)
        self.assertFalse(current.exists())


if __name__ == "__main__":
    unittest.main()
