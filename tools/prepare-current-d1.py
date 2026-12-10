"""Prepare a reviewed D1 statement batch from local read-only snapshot files."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parents[1]
IMPORT = runpy.run_path(str(ROOT / "tools/import-current.py"))
PLAN = IMPORT["PLAN"]
VERSION = IMPORT["VERSION"]
ENCODE = IMPORT["encode"]
REQUIRE = PLAN["require"]
SCHOOL, OLD_KEY, NEW_KEY = (IMPORT[key] for key in ("WOOD_SCHOOL", "WOOD_OLD_KEY", "WOOD_NEW_KEY"))
LEGACY = PLAN["LEGACY_HUMANISM"]
SOURCE_TABLES = ("ruleset_content", "ruleset_links", "ruleset_actions", "ruleset_availability")


def read_snapshot(path):
    rows = json.loads(path.read_text(encoding="utf-8-sig"))
    REQUIRE(all(row["success"] and row["meta"]["rows_written"] == 0 for row in rows),
            "Snapshot contains a failed or writing statement")
    return [row["results"] for row in rows]


def prepare(workbook, catalogue_path, guards_path):
    digest, source = PLAN["read_workbook"](workbook)
    raw = json.loads(catalogue_path.read_text(encoding="utf-8-sig"))
    classes, schools, spells, _, _, _, _, _, definitions = read_snapshot(catalogue_path)
    guards = read_snapshot(guards_path)[0]
    review = PLAN["compare"](source, raw)
    by_school = PLAN["index"](schools, "id")
    by_spell = PLAN["index"](spells, "id")
    guard_rows = PLAN["index"](guards, "kind", "id")
    belief_review = review["belief_migration"]
    REQUIRE(not belief_review["occupied_ids"] and not belief_review["missing_school_ids"]
            and all(row["status"] == "ready" for row in belief_review["school_changes"]),
            "Humanist IDs or school belief differences need fresh review")
    REQUIRE(all(row["status"] == "ready" for row in review["catalog"]["spells"]["deletion_review"]),
            "Expected both approved legacy spells with no references")
    REQUIRE(all(row["status"] == "insert" for row in review["catalog"]["spells"]["approved_additions"]),
            "Expected both newly approved spell IDs to be free")
    REQUIRE(all(row["archived"] == 0 for row in schools if row["id"] in {
        entry["school_id"] for entry in source["學派目錄"]
    }), "A CURRENT school is archived")
    REQUIRE(by_school[SCHOOL]["main_spell_id"] == OLD_KEY
            and by_school[SCHOOL]["character_references"] == 0
            and all(by_spell[key]["school_id"] == SCHOOL and by_spell[key]["archived"] == 0 for key in (OLD_KEY, NEW_KEY)),
            "Wood school Core swap conditions need review")
    REQUIRE(by_school["7493bdec"]["main_spell_id"] == "a30a123a" and by_spell["a30a123a"]["archived"] == 0,
            "Expected retained spell and original Core relationship")
    REQUIRE(guard_rows[("beliefs", LEGACY)]["archived"] == 0, "Expected old Humanism to be present")
    live_ids = [(row["kind"], row["id"]) for row in definitions]
    rows_by_table = dict(zip(SOURCE_TABLES, IMPORT["make_rows"](source, live_ids), strict=True))
    REQUIRE(any(row[:6] == (VERSION, "school", SCHOOL, "key_spell", "spell", NEW_KEY)
                for row in rows_by_table["ruleset_links"]), "Unexpected CURRENT Wood Core")
    canonical = set((kind, key) for _, kind, key, _ in rows_by_table["ruleset_content"])
    REQUIRE(all((kind, key) in live_ids for kind, key in canonical if kind in ("class", "school")),
            "A CURRENT class or school ID is absent")
    REQUIRE(all(row["archived"] == 0 for row in classes if ("class", row["id"]) in canonical),
            "A CURRENT class is archived")
    new_spells = [PLAN["approved_spell_document"](row) for row in source["法術條文"]
                  if row["行動資料既有spell_key"] in PLAN["APPROVED_SPELL_IDS"]]
    REQUIRE(sum(kind == "spell" and ("spell", key) in live_ids and by_spell[key]["archived"] == 0
                for kind, key in canonical) + len(new_spells) == 102,
            "A CURRENT spell is absent or archived")

    statements = []
    marker = "current-d1:" + digest[:16]
    applying = f"EXISTS (SELECT 1 FROM owner_checks WHERE id='{marker}:apply')"

    def add(label, sql, *params):
        REQUIRE(len(params) <= 100 and all(not isinstance(p, str) or len(p.encode()) < 1_000_000 for p in params),
                f"{label}: D1 parameter limit")
        statements.append({"label": label, "sql": sql, "params": params})

    def check(label, condition, *params, first=False):
        if first:
            condition = f"NOT {applying} OR ({condition})"
        add(label, f"INSERT INTO owner_checks(id,ok) SELECT ?, CASE WHEN ({condition}) THEN 1 ELSE 0 END",
            f"{marker}:{label}", *params)

    def mutate(label, sql, *params):
        add(label, sql.replace("{apply}", applying), *params)

    def definition_guard(label, row, first=False, version=None, archived=None, patch=()):
        args = [row["kind"], row["id"], row["version"] if version is None else version,
                row["archived"] if archived is None else archived, row["payload"]]
        expr = "?"
        if patch:
            expr = "json_set(?, " + ", ".join("?, ?" for _ in patch) + ")"
            args.extend(item for pair in patch for item in pair)
        check(label, f"EXISTS(SELECT 1 FROM definitions WHERE kind=? AND id=? AND version=? AND archived=? AND payload={expr})",
              *args, first=first)

    migrations = [p.name for p in sorted((ROOT / "live/migrations").glob("*.sql"))]
    check("migration-names", """(SELECT COUNT(*) FROM d1_migrations) = json_array_length(?)
      AND NOT EXISTS(SELECT name FROM d1_migrations EXCEPT SELECT value FROM json_each(?))
      AND (SELECT COUNT(*) FROM site_owner)=1""", ENCODE(migrations), ENCODE(migrations))
    add("mark-first-import", "INSERT INTO owner_checks(id,ok) SELECT ?,1 WHERE NOT EXISTS "
        "(SELECT 1 FROM ruleset_releases WHERE ruleset_version=?)", f"{marker}:apply", VERSION)
    for table in SOURCE_TABLES:
        check("empty-" + table, f"NOT EXISTS (SELECT 1 FROM {table} WHERE ruleset_version=?)", VERSION, first=True)
    identities = ENCODE([list(row) for row in live_ids if row[0] in ("school", "class")])
    check("catalogue-identities", """(SELECT COUNT(*) FROM definitions WHERE kind IN ('class','school'))=json_array_length(?)
      AND NOT EXISTS(SELECT kind,id FROM definitions WHERE kind IN ('class','school')
      EXCEPT SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))""",
          identities, identities, first=True)
    check("free-humanist-ids", "NOT EXISTS(SELECT 1 FROM definitions WHERE id IN (SELECT value FROM json_each(?)))",
          ENCODE(sorted(PLAN["NEW_BELIEFS"])), first=True)

    for payload in new_spells:
        check("free-spell-" + payload["system_id"], """NOT EXISTS(SELECT 1 FROM definitions WHERE id=?)
          AND NOT EXISTS(SELECT 1 FROM catalog_spells WHERE school_id=? AND name_zh=?)""",
              payload["system_id"], payload["School"], payload["Spell Name (Chinese)"], first=True)
        check("active-parent-" + payload["system_id"], """EXISTS(SELECT 1 FROM catalog_schools s JOIN definitions d
          ON d.kind='school' AND d.id=s.id AND d.archived=0 JOIN definitions c ON c.kind='class'
          AND c.id=s.class_id AND c.archived=0 WHERE s.id=? AND s.class_id=?)""",
              payload["School"], by_school[payload["School"]]["class_id"], first=True)

    for spell_id in (*PLAN["DELETED_SPELL_IDS"], OLD_KEY, NEW_KEY, "a30a123a"):
        row = by_spell[spell_id]
        definition_guard("spell-before-" + spell_id,
                         dict(row, kind="spell", payload=row["source_payload"]), first=True)
    definition_guard("retained-school-before", guard_rows[("school", "7493bdec")], first=True)
    definition_guard("old-belief-before", guard_rows[("beliefs", LEGACY)], first=True)
    school_patches = {row["school_id"]: [("$.Belief", row["to"])] for row in belief_review["school_changes"]}
    school_patches.setdefault(SCHOOL, []).append(('$."Main Spell"', NEW_KEY))
    for school_id in school_patches:
        definition_guard("school-before-" + school_id, guard_rows[("school", school_id)], first=True)

    removed_ids = ENCODE(list(PLAN["DELETED_SPELL_IDS"]))
    check("old-spell-references", """NOT EXISTS (SELECT 1 FROM json_each(?) p WHERE
      EXISTS (SELECT 1 FROM character_spells r WHERE r.spell_id=p.value)
      OR EXISTS (SELECT 1 FROM catalog_schools s WHERE s.main_spell_id=p.value)
      OR EXISTS (SELECT 1 FROM definition_links l WHERE l.target_kind='spell' AND l.target_id=p.value)
      OR EXISTS (SELECT 1 FROM character_profiles c WHERE instr(',' || replace(COALESCE(c.source_spells,''),' ','') || ',', ',' || p.value || ',')>0))""",
          removed_ids, first=True)
    check("wood-school-references", """NOT EXISTS(SELECT 1 FROM character_profiles WHERE school_id=?)
          AND NOT EXISTS(SELECT 1 FROM characters WHERE json_extract(sheet,'$.School')=?)""",
          SCHOOL, SCHOOL, first=True)

    adopted = [row for row in review["info_adoption"] if row["status"] not in ("archived", "conflict")]
    def info_fields(row):
        return [row[field] for field in ("name", "content", "position")]

    for row in adopted:
        key, old = row["id"], row["before"]
        check("info-link-before-" + key,
              "NOT EXISTS(SELECT 1 FROM archive_info_ruleset WHERE info_id=?)", key, first=True)
        if old:
            check("info-before-" + key, """EXISTS(SELECT 1 FROM archive_info
                WHERE id=? AND version=? AND archived=0 AND name=? AND content=? AND position=?)""",
                  key, old["version"], *info_fields(old), first=True)
        else:
            check("info-before-" + key, "NOT EXISTS(SELECT 1 FROM archive_info WHERE id=?)", key, first=True)

    mutate("release", "INSERT INTO ruleset_releases SELECT ?,? WHERE {apply}", VERSION, digest)
    for table, rows in rows_by_table.items():
        fields = ",".join(f"json_extract(value,'$[{idx}]')" for idx in range(len(rows[0])))
        # Keep payloads well below D1's limits and validate every staged field on both runs.
        for offset in range(0, len(rows), 64):
            unit = ENCODE(rows[offset:offset + 64])
            mutate(f"stage-{table}-{offset}", f"INSERT INTO {table} SELECT {fields} FROM json_each(?) WHERE {{apply}}", unit)
            check(f"verify-{table}-{offset}", f"NOT EXISTS(SELECT {fields} FROM json_each(?) EXCEPT SELECT * FROM {table} WHERE ruleset_version=?)",
                  unit, VERSION)
        check(f"count-{table}", f"(SELECT COUNT(*) FROM {table} WHERE ruleset_version=?)=?", VERSION, len(rows))

    additions = [("spell", payload) for payload in new_spells]
    for row in source["信念目錄"]:
        key = row["belief_id"]
        if key not in PLAN["NEW_BELIEFS"]:
            continue
        label = IMPORT["belief_payload"](row)
        additions.append(("beliefs", {
            "system_id": key, "Name": row["Name"], "Title": row["Title"], "Quote": row["Quote"],
            "Manifestation": label["manifestation"], "Category": label["category"], "Enable": True,
            "Name (Chinese)": label["name_zh"], "Name (English)": label["name_en"],
            "Title (Chinese)": label["title_zh"], "Title (English)": label["title_en"],
        }))
    for kind, payload in additions:
        key = payload["system_id"]
        encoded = ENCODE(payload)
        mutate("add-definition-" + key, "INSERT INTO definitions(kind,id,payload) SELECT ?,?,? WHERE {apply}",
               kind, key, encoded)
        definition_guard("verify-definition-" + key,
                         {"kind": kind, "id": key, "payload": encoded, "version": 0, "archived": 0})
    for school_id, patch in sorted(school_patches.items()):
        placeholders = ", ".join("?, ?" for _ in patch)
        row = guard_rows[("school", school_id)]
        mutate("update-school-" + school_id,
               f"UPDATE definitions SET payload=json_set(payload,{placeholders}),version=version+1 WHERE kind='school' AND id=? AND {{apply}}",
               *(item for pair in patch for item in pair), school_id)
        definition_guard("verify-school-" + school_id, row, version=row["version"] + 1, patch=patch)
    mutate("archive-old-belief", "UPDATE definitions SET archived=1,version=version+1 WHERE kind='beliefs' AND id=? AND {apply}", LEGACY)
    old_belief = guard_rows[("beliefs", LEGACY)]
    definition_guard("verify-old-belief", old_belief, version=old_belief["version"] + 1, archived=1)
    mutate("delete-approved-spells", "DELETE FROM definitions WHERE kind='spell' AND id IN (SELECT value FROM json_each(?)) AND {apply}", removed_ids)
    check("verify-approved-spells-deleted", "NOT EXISTS(SELECT 1 FROM definitions WHERE kind='spell' AND id IN (SELECT value FROM json_each(?)))",
          removed_ids)
    check("verify-retained-spell", """EXISTS(SELECT 1 FROM catalog_schools s JOIN definitions d
        ON d.kind='spell' AND d.id=s.main_spell_id AND d.archived=0 WHERE s.id='7493bdec' AND s.main_spell_id='a30a123a')""")
    for row in adopted:
        key, old, desired, status = row["id"], row["before"], row["desired"], row["status"]
        if status == "insert":
            mutate("insert-info-" + key, "INSERT INTO archive_info(id,name,content,position) SELECT ?,?,?,? WHERE {apply}",
                   key, *info_fields(desired))
        elif status == "update":
            mutate("update-info-" + key, "UPDATE archive_info SET name=?,content=?,position=?,version=version+1 WHERE id=? AND {apply}",
                   *info_fields(desired), key)
        mutate("link-info-" + key, "INSERT INTO archive_info_ruleset(info_id,ruleset_version) SELECT ?,? WHERE {apply}", key, VERSION)
        newest = old["version"] + (status == "update") if old else 0
        check("verify-info-" + key, """EXISTS(SELECT 1 FROM archive_info a JOIN archive_info_ruleset r ON a.id=r.info_id
          WHERE a.id=? AND a.version=? AND a.archived=0 AND a.name=? AND a.content=? AND a.position=? AND r.ruleset_version=?)""",
              key, newest, *info_fields(desired), VERSION)

    check("verify-release-digest", "EXISTS(SELECT 1 FROM ruleset_releases WHERE ruleset_version=? AND source_sha256=?)", VERSION, digest)
    add("clear-checks", "DELETE FROM owner_checks WHERE substr(id,1,?)=?", len(marker)+1, marker+":")
    manifest = {
        "format": "oria-current-d1-batch-v1", "source_sha256": digest,
        "snapshot_sha256": {path.name: sha256(path.read_bytes()).hexdigest() for path in (catalogue_path, guards_path)},
        "required_migrations": migrations, "source_counts": {table: len(rows) for table, rows in rows_by_table.items()},
        "info": dict(Counter(row["status"] for row in review["info_adoption"])),
        "school_updates": len(school_patches), "school_belief_updates": len(belief_review["school_changes"]),
        "new_beliefs": sorted(PLAN["NEW_BELIEFS"]), "old_belief_archived": LEGACY,
        "retained_spell": "a30a123a", "new_spells": [row["system_id"] for row in new_spells],
        "deleted_spells": list(PLAN["DELETED_SPELL_IDS"]),
        "wood_core": {"from": OLD_KEY, "to": NEW_KEY},
        "legacy_holders_unchanged": belief_review["legacy_holders"],
        "baseline_catalogue_diff_rows": {kind: len(data["review"]) for kind, data in review["catalog"].items()
                                         if kind in ("classes", "schools", "spells", "beliefs")},
        "statements": statements,
    }
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("workbook", "catalogue", "guards", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    manifest = prepare(args.workbook, args.catalogue, args.guards)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(manifest, output, ensure_ascii=False, indent=2)
        output.write("\n")
    summary = {key: value for key, value in manifest.items() if key != "statements"}
    print(json.dumps(summary, ensure_ascii=False, indent=2))
