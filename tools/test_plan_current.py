"""Focused checks for adding the two approved spell IDs to a dry-run."""

from pathlib import Path
import json
import runpy
import sqlite3
import unittest


planner = runpy.run_path(str(Path(__file__).with_name("plan-current.py")))
APPROVED = planner["APPROVED_SPELL_IDS"]


class ApprovedSpellMappingsTest(unittest.TestCase):
    def setUp(self):
        self.new_spells = [
            {
                "行動資料既有spell_key": key,
                "原稿法術 ID": None,
                "法術名稱": name,
                "英文名稱": None,
                "學派 ID": school,
                "距離、目標與範圍": None,
                "完整效果": "測試條文",
            }
            for key, (_, school, name) in APPROVED.items()
        ]
        self.source = {
            "職業目錄": [],
            "學派目錄": [],
            "法術條文": self.new_spells,
            "信念目錄": [],
            "網站資訊頁": [],
            "職業能力條文": [],
            "角色成長": [],
        }
        legacy = [
            {"id": "49ecc86c", "name_zh": "震懾氣場", "school_id": "2ec108e4"},
            {"id": "d2cc3efe", "name_zh": "守護力場", "school_id": "89ef00a6"},
            {"id": "a30a123a", "name_zh": "窺探光暈", "school_id": "7493bdec"},
        ]
        for row in legacy:
            row["version"] = 0
            row["source_payload"] = json.dumps({
                "system_id": row["id"],
                "Spell Name (Chinese)": row["name_zh"],
                "School": row["school_id"],
            }, ensure_ascii=False)
            row.update(dict.fromkeys(planner["SPELL_REFERENCE_COUNTS"], 0))
        definitions = [{"kind": "spell", "id": row["id"]} for row in legacy]
        self.snapshot = [
            {"success": True, "meta": {"rows_written": 0}, "results": rows}
            for rows in ([], [], legacy, [], [], [], [{}], [], definitions)
        ]

    def test_new_ids_and_explicit_deletions_are_separate(self):
        spells = planner["compare"](self.source, self.snapshot)["catalog"]["spells"]
        self.assertEqual(
            {row["id"]: row["revision"] for row in spells["review"]},
            {"b1cb79ed": None, "6f77b249": None},
        )
        self.assertEqual(spells["absent_from_current_preserve"], ["a30a123a"])
        self.assertEqual(
            {row["id"]: row["status"] for row in spells["deletion_review"]},
            {"49ecc86c": "ready", "d2cc3efe": "ready"},
        )

    def test_existing_id_in_another_kind_blocks_plan(self):
        self.snapshot[-1]["results"].append({"kind": "weapon", "id": "b1cb79ed"})
        with self.assertRaisesRegex(ValueError, "already occupied"):
            planner["compare"](self.source, self.snapshot)

    def test_new_same_name_in_school_requires_review(self):
        self.snapshot[2]["results"][0]["name_zh"] = "伺服附能"
        with self.assertRaisesRegex(ValueError, "same school and name"):
            planner["compare"](self.source, self.snapshot)

    def test_approved_mapping_does_not_apply_if_source_identity_changes(self):
        self.new_spells[0]["學派 ID"] = "a30a123a"
        with self.assertRaisesRegex(ValueError, "no longer matches"):
            planner["compare"](self.source, self.snapshot)

    def test_source_cannot_assign_an_approved_id_to_another_spell(self):
        self.new_spells.append(
            {**self.new_spells[0], "行動資料既有spell_key": "another-spell", "原稿法術 ID": "b1cb79ed"}
        )
        with self.assertRaisesRegex(ValueError, "Duplicate resolved spell ID"):
            planner["compare"](self.source, self.snapshot)

    def test_core_reference_is_reported_and_excluded_from_delete_statement(self):
        self.snapshot[1]["results"].append({
            "id": "test-school", "name_zh": "測試學派", "main_spell_id": "d2cc3efe"
        })
        self.snapshot[2]["results"][1]["core_references"] = 1
        spells = planner["compare"](self.source, self.snapshot)["catalog"]["spells"]
        blocked = next(row for row in spells["deletion_review"] if row["id"] == "d2cc3efe")
        self.assertEqual(blocked["status"], "blocked")
        self.assertEqual(blocked["core_schools"], [{"id": "test-school", "name": "測試學派"}])
        self.assertNotIn("d2cc3efe", spells["guarded_deletion_sql"])

    def test_delete_statement_rechecks_versions_payloads_and_references_atomically(self):
        sql = planner["compare"](self.source, self.snapshot)["catalog"]["spells"]["guarded_deletion_sql"]
        with sqlite3.connect(":memory:") as db:
            migrations = Path(__file__).resolve().parents[1] / "live" / "migrations"
            for migration in sorted(migrations.glob("*.sql")):
                db.executescript(migration.read_text(encoding="utf-8"))
            db.executemany(
                "INSERT INTO definitions(kind,id,payload) VALUES('spell',?,?)",
                [(row["id"], row["source_payload"]) for row in self.snapshot[2]["results"]],
            )
            db.execute("INSERT INTO definitions(kind,id,payload) VALUES('spell','unrelated','{}')")
            db.execute("INSERT INTO definitions(kind,id,payload) VALUES('school','7493bdec',?)",
                       (json.dumps({"Main Spell": "a30a123a"}, ensure_ascii=False),))
            db.execute("UPDATE definitions SET version=1 WHERE id='d2cc3efe'")
            self.assertEqual(db.execute(sql).fetchall(), [])
            db.execute("UPDATE definitions SET version=0, payload='{}' WHERE id='d2cc3efe'")
            self.assertEqual(db.execute(sql).fetchall(), [])
            db.execute("UPDATE definitions SET payload=? WHERE id='d2cc3efe'",
                       (self.snapshot[2]["results"][1]["source_payload"],))
            db.execute("INSERT INTO campaigns(id,name) VALUES('demo','Demo')")
            db.execute("INSERT INTO characters(id,campaign_id,owner_email,sheet,state) "
                       "VALUES('demo','demo','example@example.invalid','{}','{}')")
            db.execute("INSERT INTO character_spells VALUES('demo','49ecc86c')")
            self.assertEqual(db.execute(sql).fetchall(), [])
            db.execute("DELETE FROM character_spells WHERE character_id='demo'")
            self.assertEqual({row[0] for row in db.execute(sql)}, set(planner["DELETED_SPELL_IDS"]))
            self.assertEqual(db.execute(sql).fetchall(), [])
            self.assertEqual(sorted(db.execute("SELECT id FROM catalog_spells").fetchall()),
                             [("a30a123a",), ("unrelated",)])
            self.assertEqual(db.execute("SELECT main_spell_id FROM catalog_schools").fetchone(), ("a30a123a",))
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])


if __name__ == "__main__":
    unittest.main()
