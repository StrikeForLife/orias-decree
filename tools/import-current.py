"""Import canonical v1.1 content into a new, isolated SQLite rehearsal database."""

import argparse
from collections import Counter
from contextlib import closing
import json
from pathlib import Path
import runpy
import sqlite3
import sys


ROOT = Path(__file__).resolve().parents[1]
PLAN = runpy.run_path(str(ROOT / "tools/plan-current.py"))
VERSION = "1.1"
SCHEMA = "0005_ruleset_catalog.sql"
INFO_SCHEMA = "0013_archive_info_ruleset.sql"
WOOD_SCHOOL, WOOD_OLD_KEY, WOOD_NEW_KEY = "5f8bf7c6", "b3b02202", "e0ddf782"
CLASS_IDS = {
    "游俠": "f14e9b2c", "野戰兵": "0256f63b", "民俗法使": "52e1db22", "指揮官": "38d000cd",
    "法源技士": "e3248669", "匠理士": "e6ce0897", "特戰兵": "52596087", "正道使": "16f39120",
}
# Explicit boundaries keep the full English name or title, including multi-word titles.
BELIEF_LABELS = {
    "2335050c": ("光明", "原初之光"), "610a2f51": ("現實", "擎世之主"),
    "167d8e9d": ("規律", "至高天"), "86718b8a": ("永恆", "永古寰宇"),
    "368c14c1": ("知識", "萬洋領主"), "fb43faea": ("自由", "無常翺翼"),
    "a92643e5": ("生命", "百相走獸"), "26e6815c": ("破敗", "毀滅大能"),
    "22c3b301": ("豐饒", "萬變綻華"), "6c89727e": ("主權", "凡人統帥"),
    "ededfe6e": ("力量", "絕對意志"), "6eb987d9": ("天工", "機械臨神"),
    "2c24f411": ("太初", "化世回音"), "6cdf7771": ("恨惡", "命運執政"),
    "7d7ead1e": ("夢念", "守夢者"), "c0a684e4": ("鬥爭", "不息饕火"),
    "e6050c0f": ("佩拉紀亞人本學派", "涻納哲學"), "db609a82": ("伊索尼斯人本學派", "涻納哲學"),
    "5cd1d426": ("德米黛菲亞人本學派", "涻納哲學"), "04dba4ed": ("涻聯研人本學派", "涻納哲學"),
}
PROTECTED_TABLES = (
    "users", "site_owner", "sessions", "campaigns", "access_grants", "characters",
    "character_profiles", "character_resources", "character_wounds", "character_base_stats",
    "character_growth", "character_beliefs", "character_spells", "character_weapons",
    "session_notes", "operations", "owner_audit", "normalization_legacy_characters",
    "normalization_legacy_definitions", "archive_info",
)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def belief_payload(row):
    key = row["belief_id"]
    name_zh, title_zh = BELIEF_LABELS[key]
    parsed = {}
    for field, zh, combined in (("name", name_zh, row["Name"]), ("title", title_zh, row["Title"])):
        prefix = zh + " "
        PLAN["require"](combined.startswith(prefix) and len(combined) > len(prefix),
                        f"{key}: review bilingual {field} boundary")
        parsed.update({field + "_zh": zh, field + "_en": combined[len(prefix):]})
    return {**parsed, "quote": row["Quote"], "manifestation": row["Manifestation"],
            "category": row["類別"]}


def make_rows(source, definitions):
    resolve = PLAN["resolve_spell_ids"](PLAN["index"](source["法術條文"], "行動資料既有spell_key"))
    core_levels = PLAN["CORE_LEVELS"]
    PLAN["require"](set(CLASS_IDS) == {row["class_name"] for row in source["職業目錄"]},
                    "Review class ID mapping")
    PLAN["require"](set(BELIEF_LABELS) == {row["belief_id"] for row in source["信念目錄"]},
                    "Review bilingual belief mapping")
    content, links, actions = [], [], []

    def add(kind, key, body):
        content.append((VERSION, kind, key, encode(body)))

    def link(kind, key, relation, target_kind, target_id):
        links.append((VERSION, kind, key, relation, target_kind, target_id))

    for tab, kind, key_field in (("通用規則", "rule", "rule_id"), ("角色成長", "growth", "Level")):
        for row in source[tab]:
            add(kind, str(row[key_field]), row)
    for row in source["職業目錄"]:
        add("class", CLASS_IDS[row["class_name"]], row)
    for row in source["信念目錄"]:
        add("belief", row["belief_id"], belief_payload(row))
    for row in source["學派目錄"]:
        key = row["school_id"]
        add("school", key, row)
        link("school", key, "class", "class", CLASS_IDS[row["class_name"]])
        link("school", key, "initial_belief", "belief", row["belief_id"])
        link("school", key, "key_spell", "spell", resolve[row["key_spell_key"]])
    for row in source["法術條文"]:
        key = resolve[row["行動資料既有spell_key"]]
        add("spell", key, row)
        link("spell", key, "school", "school", row["學派 ID"])
    for row in source["職業能力條文"]:
        level, class_id = row["等級"], CLASS_IDS[row["職業"]]
        key = f"{class_id}:{level}"
        kind = "class_perk" if level in core_levels else "class_entrance"
        add(kind, key, row)
        link(kind, key, "class", "class", class_id)
    for row in source["學派能力條文"]:
        school, level = row["學派 ID"], row["等級"]
        key = f"{school}:{level}"
        add("school_perk", key, row)
        link("school_perk", key, "school", "school", school)
    for row in source["網站資訊頁"]:
        key = row["system_id"]
        related = json.loads(row["related_info_ids"] or "[]")
        add("info", key, {**row, "related_info_ids": related})
        for target in related:
            link("info", key, "related", "info", target)

    for tab, kind in zip(PLAN["ACTION_TABS"], ("spell", "class_perk", "school_perk", "class_perk"), strict=True):
        for row in source[tab]:
            if kind == "spell":
                key = resolve[row["spell_key"]]
            elif kind == "school_perk":
                key = row["perk_key"]
            else:
                key = f"{CLASS_IDS[row['class_name']]}:{row['level']}"
            action = row.get("action_key", "base")
            conditions = row.get("conditions_json")
            actions.append((
                VERSION, kind, key, action, row.get("action_role"), row.get("actor"),
                row["resource_owner"], row["statistic_provider"],
                *(row[field] for field in PLAN["ACTION_COSTS"]), row.get("wp_cost"),
                row["frequency_scope"], row["frequency_limit"], row.get("cast_event"),
                row.get("core_event"), encode(json.loads(conditions)) if conditions else None,
                row.get("implementation_status"), encode(row),
            ))
    # A parent class can be disabled independently of the school's own selection flag.
    current = {(kind, key) for _, kind, key, _ in content if kind in ("class", "school")}
    known = {(kind, key) for kind, key in definitions if kind in ("class", "school")}
    availability = [(VERSION, kind, key, int((kind, key) in current))
                    for kind, key in sorted(current | known)]
    return content, links, actions, availability


def stage_release(db, digest, source):
    prior = db.execute("SELECT source_sha256 FROM ruleset_releases WHERE ruleset_version = ?", (VERSION,)).fetchone()
    PLAN["require"](not prior or prior[0] == digest, "Ruleset version already has a different source SHA-256")
    definitions = db.execute("SELECT kind,id FROM definitions").fetchall()
    content, links, actions, availability = make_rows(source, definitions)
    table_rows = {
        "ruleset_content": content, "ruleset_links": links,
        "ruleset_actions": actions, "ruleset_availability": availability,
    }
    if not prior:
        db.execute("INSERT INTO ruleset_releases VALUES(?,?)", (VERSION, digest))
    for table, rows in table_rows.items():
        if prior:
            stored = set(db.execute(f"SELECT * FROM {table} WHERE ruleset_version=?", (VERSION,)))
            PLAN["require"](stored == set(rows), f"Staged {table} differs from the validated release")
        else:
            markers = ",".join("?" for _ in rows[0])
            db.executemany(f"INSERT INTO {table} VALUES({markers})", rows)
    return {
        "mode": "verified_existing" if prior else "staged",
        "content": dict(sorted(Counter(row[1] for row in content).items())),
        "links": len(links), "actions": len(actions),
        "open_classes": sum(row[3] for row in availability if row[1] == "class"),
        "open_schools": sum(row[3] for row in availability if row[1] == "school"),
    }


def snapshot(db):
    sql = (ROOT / "tools/current-baseline.sql").read_text(encoding="utf-8")
    db.row_factory = sqlite3.Row
    try:
        return [
            {"success": True, "meta": {"rows_written": 0},
             "results": [dict(row) for row in db.execute(statement)]}
            for statement in sql.split(";") if statement.strip()
        ]
    finally:
        db.row_factory = None


def install_schema(db, has_baseline):
    supported = sorted(path for path in (ROOT / "live/migrations").glob("*.sql") if path.name <= SCHEMA)
    PLAN["require"](supported and supported[-1].name == SCHEMA, "Missing v1.1 schema migration")
    migrations = supported
    if has_baseline:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        PLAN["require"]({"archive_info", "catalog_schools", "character_profiles"} <= tables,
                        "Baseline SQLite must already contain migrations 0001–0004")
        migrations = [migrations[-1]] if "ruleset_releases" not in tables else []
    for path in migrations:
        db.executescript(path.read_text(encoding="utf-8"))
    db.execute("CREATE TABLE IF NOT EXISTS local_migrations(name TEXT PRIMARY KEY)")
    db.executemany("INSERT OR IGNORE INTO local_migrations(name) VALUES(?)",
                   [(path.name,) for path in supported])
    db.commit()


def protected_rows(db):
    return {table: db.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            for table in PROTECTED_TABLES}


def rehearse_info_changes(db, entries, before):
    expected = {row[0]: row for row in before}
    adopted, linked = [], []
    for entry in entries:
        key, status, data = entry["id"], entry["status"], entry["desired"]
        if status in ("archived", "conflict"):
            continue
        values = (data["name"], data["content"], data["position"])
        if status == "insert":
            db.execute("INSERT INTO archive_info(id,name,content,position) VALUES(?,?,?,?)",
                       (key, *values))
            expected[key] = (key, *values, 0, 0)
            adopted.append(key)
        elif status == "update":
            old = entry["before"]
            result = db.execute("""
                UPDATE archive_info SET name=?,content=?,position=?,version=version+1
                WHERE id=? AND version=? AND archived=0 AND name=? AND content=? AND position=?
            """, (*values, key, old["version"], old["name"], old["content"], old["position"]))
            PLAN["require"](result.rowcount == 1, f"{key}: information page changed during rehearsal")
            expected[key] = (key, *values, old["version"] + 1, 0)
            adopted.append(key)
        result = db.execute("INSERT INTO archive_info_ruleset VALUES(?,?) ON CONFLICT(info_id) DO NOTHING",
                            (key, VERSION))
        PLAN["require"](db.execute(
            "SELECT ruleset_version FROM archive_info_ruleset WHERE info_id=?", (key,)
        ).fetchone() == (VERSION,), f"{key}: information page is linked to another ruleset")
        if result.rowcount:
            linked.append(key)
    # Keep row order as well as every unchanged field when verifying protected records.
    return {"published_ids": adopted, "linked_ids": linked}, list(expected.values())


def rehearse_belief_changes(db, source, review):
    require = PLAN["require"]
    legacy = PLAN["LEGACY_HUMANISM"]
    require(not any(row["status"] == "review" for row in review["school_changes"]),
            "An existing CURRENT school has an unreviewed belief mapping")
    inserted, changed_schools = [], []
    for row in source["信念目錄"]:
        key = row["belief_id"]
        if key not in PLAN["NEW_BELIEFS"]:
            continue
        labels = belief_payload(row)
        payload = {
            "system_id": key, "Name": row["Name"], "Title": row["Title"], "Quote": row["Quote"],
            "Manifestation": labels["manifestation"], "Category": labels["category"], "Enable": True,
            "Name (Chinese)": labels["name_zh"], "Name (English)": labels["name_en"],
            "Title (Chinese)": labels["title_zh"], "Title (English)": labels["title_en"],
        }
        occupied = db.execute("SELECT kind,payload,archived FROM definitions WHERE id=?", (key,)).fetchall()
        if occupied:
            require(len(occupied) == 1 and occupied[0][0] == "beliefs" and
                    json.loads(occupied[0][1]) == payload and not occupied[0][2],
                    f"{key}: occupied humanist belief ID requires review")
            continue
        db.execute("INSERT INTO definitions(kind,id,payload) VALUES('beliefs',?,?)", (key, encode(payload)))
        inserted.append(key)
    for entry in review["school_changes"]:
        result = db.execute("""
            UPDATE definitions SET payload=json_set(payload,'$.Belief',?),version=version+1
            WHERE kind='school' AND id=? AND version=? AND archived=0 AND json_extract(payload,'$.Belief')=?
        """, (entry["to"], entry["school_id"], entry["version"], legacy))
        require(result.rowcount == 1, f"{entry['school_id']}: school belief changed during rehearsal")
        changed_schools.append(entry["school_id"])
    # Soft-delete the catalogue entry while retaining character and audit references.
    archived = db.execute("""
        UPDATE definitions SET archived=1,version=version+1
        WHERE kind='beliefs' AND id=? AND archived=0
    """, (legacy,))
    return {
        "inserted_ids": sorted(inserted), "updated_school_ids": sorted(changed_schools),
        "legacy_archived": archived.rowcount == 1,
    }


def rehearse_catalog_additions(db, source):
    require = PLAN["require"]
    schools = PLAN["index"](source["學派目錄"], "school_id")
    actions = source["法術行動資料"]
    new_definitions = {}
    for row in source["法術條文"]:
        key = row["行動資料既有spell_key"]
        if key not in PLAN["APPROVED_SPELL_IDS"]:
            continue
        payload = PLAN["approved_spell_document"](row)
        spell, school = payload["system_id"], payload["School"]
        primary = [action for action in actions if action["spell_key"] == key and action["action_role"] == "primary"]
        require(len(primary) == 1 and primary[0]["resource_owner"] == "caster"
                and primary[0]["ap_cost"] == primary[0]["reaction_quota"] == 0
                and primary[0]["ba_quota"] == 1,
                f"{key}: review the projected action type")
        parent = db.execute("""
            SELECT s.class_id FROM catalog_schools s
            JOIN definitions d ON d.kind='school' AND d.id=s.id AND d.archived=0
            JOIN definitions c ON c.kind='class' AND c.id=s.class_id AND c.archived=0
            WHERE s.id=?
        """, (school,)).fetchone()
        require(parent == (CLASS_IDS[schools[school]["class_name"]],),
                f"{spell}: approved spell requires its existing school and class")
        if not db.execute("SELECT 1 FROM definitions WHERE kind='spell' AND id=?", (spell,)).fetchone():
            encoded = encode(payload)
            db.execute("INSERT INTO definitions(kind,id,payload) VALUES('spell',?,?)", (spell, encoded))
            new_definitions[("spell", spell)] = (encoded, 0, 0)
    return new_definitions


def rehearse_wood_key(db):
    require = PLAN["require"]
    school = db.execute("""
        SELECT c.main_spell_id,d.version,d.archived FROM catalog_schools c
        JOIN definitions d ON d.kind='school' AND d.id=c.id WHERE c.id=?
    """, (WOOD_SCHOOL,)).fetchone()
    if school is None:
        return "school_absent"
    old, version, archived = school
    require(not archived and old in (WOOD_OLD_KEY, WOOD_NEW_KEY),
            "Wood school core changed since review")
    linked = db.execute("""
        SELECT target_id FROM ruleset_links
        WHERE ruleset_version=? AND source_kind='school' AND source_id=? AND relation='key_spell'
    """, (VERSION, WOOD_SCHOOL)).fetchall()
    require(linked == [(WOOD_NEW_KEY,)], "CURRENT wood school Key does not match the approved swap")
    options = db.execute("""
        SELECT s.id FROM catalog_spells s JOIN definitions d ON d.kind='spell' AND d.id=s.id
        WHERE s.id IN (?,?) AND s.school_id=? AND d.archived=0
    """, (WOOD_OLD_KEY, WOOD_NEW_KEY, WOOD_SCHOOL)).fetchall()
    require({row[0] for row in options} == {WOOD_OLD_KEY, WOOD_NEW_KEY},
            "Both wood school spells must remain in their original school")
    if old == WOOD_NEW_KEY:
        return "already_current"
    result = db.execute("""
        UPDATE definitions SET payload=json_set(payload,'$."Main Spell"',?),version=version+1
        WHERE kind='school' AND id=? AND version=? AND archived=0 AND json_extract(payload,'$."Main Spell"')=?
          AND NOT EXISTS (SELECT 1 FROM character_profiles WHERE school_id=?)
    """, (WOOD_NEW_KEY, WOOD_SCHOOL, version, WOOD_OLD_KEY, WOOD_SCHOOL))
    require(result.rowcount == 1, "Wood school is now in use or its definition changed")
    return "swapped"


def verify_definition_changes(before, after, removed, beliefs, review, added, wood_key):
    require = PLAN["require"]
    expected = {row[:2]: row[2:] for row in before if row[:2] not in removed}
    expected.update(added)
    actual = {row[:2]: row[2:] for row in after}
    if wood_key == "swapped":
        key = ("school", WOOD_SCHOOL)
        payload, version, archived = expected.pop(key)
        next_payload, next_version, next_archived = actual.pop(key)
        require(json.loads(next_payload) == {**json.loads(payload), "Main Spell": WOOD_NEW_KEY}
                and next_version == version + 1 and next_archived == archived,
                "Wood school changed beyond the approved Key swap")
    if beliefs:
        for key in beliefs["inserted_ids"]:
            require(actual.pop(("beliefs", key), None) is not None, f"{key}: missing new belief")
        updates = {
            ("school", entry["school_id"]): ("Belief", entry["to"])
            for entry in review["school_changes"]
            if entry["school_id"] in beliefs["updated_school_ids"]
        }
        if beliefs["legacy_archived"]:
            key = ("beliefs", PLAN["LEGACY_HUMANISM"])
            payload, version, _ = expected.pop(key)
            require(actual.pop(key, None) == (payload, version + 1, 1),
                    "Legacy humanism changed beyond archiving")
        for key, (field, value) in updates.items():
            payload, version, archived = expected.pop(key)
            require(key in actual, f"{key[1]}: existing definition missing")
            next_payload, next_version, next_archived = actual.pop(key)
            require(json.loads(next_payload) == {**json.loads(payload), field: value}
                    and next_version == version + 1 and next_archived == archived,
                    f"{key[1]}: definition changed beyond the reviewed field")
    require(expected == actual, "Existing catalogue changed outside the reviewed edits")


def rehearse(workbook, database, baseline=None, rehearse_deletions=False, rehearse_beliefs=False,
             rehearse_info=False, rehearse_catalog=False):
    digest, source = PLAN["read_workbook"](workbook)
    if baseline is not None:
        PLAN["require"](baseline.is_file(), "Baseline must be an existing local SQLite file")
    # Exclusive creation prevents changes to an existing SQLite file, including the baseline.
    with database.open("xb"):
        pass
    try:
        with closing(sqlite3.connect(database)) as db:
            if baseline is not None:
                with closing(sqlite3.connect(baseline.resolve().as_uri() + "?mode=ro", uri=True)) as original_db:
                    original_db.backup(db)
            db.execute("PRAGMA foreign_keys=ON")
            install_schema(db, baseline is not None)
            if rehearse_info and not db.execute(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archive_info_ruleset'"
            ).fetchone():
                db.executescript((ROOT / "live/migrations" / INFO_SCHEMA).read_text(encoding="utf-8"))
                db.execute("INSERT INTO local_migrations(name) VALUES(?)", (INFO_SCHEMA,))
                db.commit()
            db.execute("BEGIN IMMEDIATE")
            before = protected_rows(db)
            definitions_before = db.execute("SELECT kind,id,payload,version,archived FROM definitions").fetchall()
            plan = PLAN["compare"](source, snapshot(db))
            for name, candidates in plan["class_candidates"].items():
                PLAN["require"](not candidates or candidates == [CLASS_IDS[name]],
                                f"Existing class ID differs for {name}")
            report = stage_release(db, digest, source)
            info_changes = None
            if rehearse_info:
                info_changes, before["archive_info"] = rehearse_info_changes(db, plan["info_adoption"], before["archive_info"])
            belief_review = plan["belief_migration"]
            belief_changes = rehearse_belief_changes(db, source, belief_review) if rehearse_beliefs else None
            spells = plan["catalog"]["spells"]
            added = rehearse_catalog_additions(db, source) if rehearse_catalog else {}
            wood_key = rehearse_wood_key(db) if rehearse_catalog else None
            deletion_review = spells["deletion_review"]
            deleted_ids = []
            if rehearse_deletions:
                PLAN["require"](not any(row["status"] == "blocked" for row in deletion_review),
                                "An approved old spell still has live references in the baseline")
                expected_ids = {row["id"] for row in deletion_review if row["status"] == "ready"}
                if expected_ids:
                    deleted_ids = sorted(row[0] for row in db.execute(spells["guarded_deletion_sql"]))
                    PLAN["require"](set(deleted_ids) == expected_ids, "Guarded spell deletion did not match plan")
            PLAN["require"](before == protected_rows(db), "Protected legacy data changed during rehearsal")
            removed = {("spell", key) for key in deleted_ids}
            definitions_after = db.execute("SELECT kind,id,payload,version,archived FROM definitions").fetchall()
            verify_definition_changes(definitions_before, definitions_after, removed, belief_changes,
                                      belief_review, added, wood_key)
            PLAN["require"](db.execute("PRAGMA foreign_key_check").fetchone() is None,
                            "Foreign-key check failed")
            PLAN["require"](db.execute("PRAGMA quick_check").fetchone() == ("ok",), "SQLite quick check failed")
            db.commit()
            return {
                **report, "ruleset_version": VERSION, "source_sha256": digest,
                "deleted_spell_ids_in_copy": deleted_ids, "deletion_review": deletion_review,
                "belief_review": belief_review, "belief_changes_in_copy": belief_changes,
                "info_review": [{"id": row["id"], "status": row["status"]} for row in plan["info_adoption"]],
                "info_changes_in_copy": info_changes,
                "added_spell_ids_in_copy": sorted(key for _, key in added),
                "wood_school_key_in_copy": wood_key,
                "catalog_review_counts": {kind: len(plan["catalog"][kind]["review"])
                                          for kind in ("classes", "schools", "spells")},
                "protected_tables": len(before),
            }
    except BaseException:
        database.unlink(missing_ok=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--output", type=Path, required=True, help="New local SQLite file")
    parser.add_argument("--from-sqlite", type=Path, help="Existing local baseline opened read-only")
    parser.add_argument("--rehearse-deletions", action="store_true", help="Delete approved spells in the copy")
    parser.add_argument("--rehearse-beliefs", action="store_true", help="Apply the humanist catalogue changes in the copy")
    parser.add_argument("--rehearse-info", action="store_true", help="Publish the reviewed information pages in the copy")
    parser.add_argument("--rehearse-catalog", action="store_true", help="Insert the two approved new spells in the copy")
    args = parser.parse_args()
    try:
        print(json.dumps(rehearse(args.workbook, args.output, args.from_sqlite, args.rehearse_deletions,
                                  args.rehearse_beliefs, args.rehearse_info, args.rehearse_catalog),
                         ensure_ascii=False, indent=2))
    except (ValueError, KeyError, TypeError, OSError, sqlite3.Error) as error:
        print(f"CURRENT rehearsal failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
