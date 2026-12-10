"""Validate the v1.1 workbook and compare it with an optional read-only D1 projection."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

from openpyxl import load_workbook
from openpyxl.utils.cell import coordinate_to_tuple


TABLES = {
    "通用規則": (186, ("rule_id",)),
    "職業目錄": (8, ("class_name",)),
    "學派目錄": (34, ("school_id",)),
    "信念目錄": (20, ("belief_id",)),
    "角色成長": (8, ("Level",)),
    "法術條文": (102, ("行動資料既有spell_key",)),
    "職業能力條文": (64, ("職業", "等級")),
    "學派能力條文": (68, ("學派 ID", "等級")),
    "法術行動資料": (134, ("spell_key", "action_key")),
    "職業能力行動資料": (48, ("class_name", "level")),
    "學派能力行動資料": (89, ("perk_key", "action_key")),
    "接收者操作資料": (4, ("operation_key",)),
    "網站資訊頁": (28, ("system_id",)),
    "術語索引": (291, ()),
    "實測清單": (76, ("test_id",)),
}
CORE_LEVELS = {1, 2, 3, 5, 6, 7}
ACTION_TABS = ("法術行動資料", "職業能力行動資料", "學派能力行動資料", "接收者操作資料")
ACTION_COSTS = (
    "ap_cost", "ap_attack_quota", "ap_cast_quota", "ap_move_quota", "ba_quota", "reaction_quota"
)
NEW_BELIEFS = {"e6050c0f", "db609a82", "5cd1d426", "04dba4ed"}
LEGACY_HUMANISM = "e9ba87fb"
# These IDs identify new records. Existing catalogue IDs and action keys remain valid.
APPROVED_SPELL_IDS = {
    "draft:servo_overclock": ("b1cb79ed", "2ec108e4", "伺服附能"),
    "draft:vector_burst": ("6f77b249", "89ef00a6", "矢量推進"),
}
DELETED_SPELL_IDS = {
    "49ecc86c": "震懾氣場",
    "d2cc3efe": "守護力場",
}
SPELL_REFERENCE_COUNTS = (
    "learned_references", "core_references", "definition_references", "legacy_sheet_references",
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def index(rows, *fields):
    result = {}
    for row in rows:
        parts = tuple(row[field] for field in fields)
        key = parts[0] if len(parts) == 1 else parts
        require(all(part is not None and part != "" for part in parts), f"Missing key {fields}")
        require(key not in result, f"Repeated key {fields}: {key}")
        result[key] = row
    return result


def resolve_spell_ids(spells):
    resolved = {}
    approved = set()
    for key, row in spells.items():
        source_id = row["原稿法術 ID"]
        if key in APPROVED_SPELL_IDS:
            new_id, school, name = APPROVED_SPELL_IDS[key]
            require(row["學派 ID"] == school and row["法術名稱"] == name
                    and (not source_id or source_id == new_id),
                    f"{key}: source no longer matches the approved ID mapping")
            resolved[key] = new_id
            approved.add(key)
        else:
            require(bool(source_id), f"{key}: missing source ID or approved mapping")
            resolved[key] = source_id
    require(approved == set(APPROVED_SPELL_IDS), "An approved spell key is missing from CURRENT")
    require(len(set(resolved.values())) == len(resolved), "Duplicate resolved spell ID")
    require(not DELETED_SPELL_IDS.keys() & set(resolved.values()), "A deletion ID still appears in CURRENT")
    return resolved


def approved_spell_document(row):
    new_id, school, name = APPROVED_SPELL_IDS[row["行動資料既有spell_key"]]
    return {
        "system_id": new_id, "School": school, "Spell Name (Chinese)": name,
        "Spell Name (English)": row["英文名稱"], "Spell Desc": row["完整效果"],
        "Target": row["距離、目標與範圍"], "Action Type": "Bonus Action",
        "Exclusive": "Exclusive" if row["exclusive"] else "",
    }


def read_workbook(path):
    digest, filename = path.with_name("SOURCE_MANIFEST.sha256").read_text(encoding="utf-8-sig").split()
    require(filename == path.name and digest.lower() == sha256(path.read_bytes()).hexdigest(),
            "Workbook does not match SOURCE_MANIFEST.sha256")
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        require(workbook["00 開發索引"]["A1"].value == "Oria’s Decree｜v1.1 CURRENT",
                "Expected the v1.1 CURRENT developer index")
        source = {}
        for name, (count, fields) in TABLES.items():
            headers, *values = workbook[name].values
            rows = [dict(zip(headers, row)) for row in values if any(cell is not None for cell in row)]
            require(len(rows) == count, f"{name}: expected {count} rows, found {len(rows)}")
            if fields:
                index(rows, *fields)
            source[name] = rows
        validate_source(source)
        return digest, source
    finally:
        workbook.close()


def validate_source(source):
    classes = index(source["職業目錄"], "class_name")
    schools = index(source["學派目錄"], "school_id")
    beliefs = index(source["信念目錄"], "belief_id")
    spells = index(source["法術條文"], "行動資料既有spell_key")
    resolve_spell_ids(spells)
    for school_id, school in schools.items():
        key = spells.get(school["key_spell_key"], {})
        require(school["class_name"] in classes and school["belief_id"] in beliefs
                and key.get("學派 ID") == school_id and key.get("類型") == "關鍵法術",
                f"{school_id}: invalid class, belief or Key reference")
    require({school["key_spell_key"] for school in schools.values()} ==
            {key for key, row in spells.items() if row["類型"] == "關鍵法術"},
            "Key spells and school entries differ")
    require(all(row["學派 ID"] in schools and row["職業"] == schools[row["學派 ID"]]["class_name"]
                for row in spells.values()), "Invalid spell class or school")
    require(set(spells) == {row["spell_key"] for row in source["法術行動資料"]},
            "Spell actions and spell definitions differ")
    for key, row in spells.items():
        spell_type = row["類型"]
        require(spell_type in {"關鍵法術", "普通法術"} and row["pool"] in {"oria", "sinan"}
                and row["exclusive"] in (0, 1) and row["learning_slot"] == 1
                and row["temporary_use_slot"] == 0, f"Invalid spell contract for {key}")
        admission = (row["learning_access"], row["exception"], row["exclusive"])
        permissions = {("school_only", "not_allowed", 1)} if spell_type == "關鍵法術" else {
            ("public_pool", "not_required", 0), ("school_only", "dm_individual_permission", 1)
        }
        require(admission in permissions, f"Inconsistent spell access for {key}")

    class_perks = index(source["職業能力條文"], "職業", "等級")
    class_actions = index(source["職業能力行動資料"], "class_name", "level")
    core_keys = {(name, level) for name in classes for level in CORE_LEVELS}
    require(set(class_perks) == {(name, level) for name in classes for level in range(1, 9)}
            and set(class_actions) == core_keys, "Class perk levels differ")
    for key, row in class_actions.items():
        require(row["perk_name"] == class_perks[key]["能力名稱"], f"Mismatched class perk {key}")
    for row in source["接收者操作資料"]:
        key = (row["class_name"], row["level"])
        require(key in class_actions and row["perk_name"] == class_actions[key]["perk_name"],
                f"Unresolved recipient action {row['operation_key']}")

    school_perks = source["學派能力條文"]
    perk_keys = {f"{row['學派 ID']}:{row['等級']}": row for row in school_perks}
    require(set(perk_keys) == {f"{school}:{level}" for school in schools for level in (4, 8)},
            "Missing school Mastery or Apex")
    wp = Counter()
    for row in source["學派能力行動資料"]:
        key, ref = row["perk_key"], row["canonical_rule_ref"]
        tab, cell = ref.split("!")
        row_number, column_number = coordinate_to_tuple(cell)
        require(key in perk_keys and tab == "學派能力條文" and column_number == 7
                and 2 <= row_number <= len(school_perks) + 1
                and school_perks[row_number - 2] == perk_keys[key]
                and row["perk_name"] == perk_keys[key]["能力名稱"],
                f"Unresolved school action source for {key}")
        require(row["wp_cost"] in (0, 1), f"Invalid WP cost for {key}")
        if row["wp_cost"]:
            require(row["frequency_scope"] == "per_long_rest", f"Invalid Apex frequency for {key}")
            wp[key] += row["wp_cost"]
    require(wp == {f"{school}:8": 1 for school in schools}, "Apex activation WP costs differ")

    for name in ACTION_TABS:
        for row in source[name]:
            for field in ACTION_COSTS:
                cost = row[field]
                require(type(cost) is int and cost >= 0, f"{name}: invalid {field}")
            if row.get("conditions_json"):
                require(isinstance(json.loads(row["conditions_json"]), dict),
                        f"{name}: conditions must be a JSON object")
    info = index(source["網站資訊頁"], "system_id")
    index(info.values(), "slug")
    for key, row in info.items():
        links = json.loads(row["related_info_ids"] or "[]")
        keywords = json.loads(row["keywords"] or "[]")
        require(isinstance(links, list) and all(isinstance(link, str) and link in info and link != key for link in links),
                f"Invalid archive link: {key}")
        require(len(set(links)) == len(links) and isinstance(keywords, list)
                and all(isinstance(word, str) and word.strip() for word in keywords),
                f"Invalid archive keywords or duplicate links: {key}")
        require(re.fullmatch(r"[-\w]{1,100}", key, flags=re.ASCII)
                and re.fullmatch(r"[a-z0-9-]+", row["slug"])
                and row["category"] in {"character", "combat", "checks", "health", "magic", "lore"}
                and str(row["ruleset_version"]) == "1.1"
                and type(row["sort_order"]) is int
                and isinstance(row["Name"], str) and bool(row["Name"].strip())
                and isinstance(row["Content"], str) and bool(row["Content"].strip()),
                f"Invalid archive page: {key}")


def field_diff(current, proposed):
    return {field: {"current": current.get(field), "current_workbook": value}
            for field, value in proposed.items() if current.get(field) != value}


def info_adoption_plan(source, archive):
    original = json.loads(
        (Path(__file__).resolve().parents[1] / "live/content/archive-info.json").read_text(encoding="utf-8")
    )
    pristine = {row["system_id"]: (row["Name"], row["Content"], pos)
                for pos, row in enumerate(original)}
    existing = index(archive, "id")
    entries = []
    for row in source["網站資訊頁"]:
        key = row["system_id"]
        desired = {field: row[column] for field, column in
                   (("name", "Name"), ("content", "Content"), ("position", "sort_order"))}
        current = existing.get(key)
        if not current:
            status = "insert"
        elif current["archived"]:
            status = "archived"
        elif not field_diff(current, desired):
            status = "already_current"
        elif tuple(current[field] for field in desired) == pristine.get(key):
            status = "update"
        else:
            status = "conflict"
        entries.append({"id": key, "status": status, "before": current,
                        "desired": desired, "fields": field_diff(current or {}, desired)})
    return entries


def capacity_int(value):
    if type(value) is int:
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal():
        return int(value)
    return None


def spell_deletion_plan(spells, schools, definitions):
    review = []
    for key, name in DELETED_SPELL_IDS.items():
        spell = spells.get(key)
        if spell is None:
            require(("spell", key) not in definitions, f"{key}: missing normalized spell projection")
            review.append({"id": key, "name": name, "status": "already_absent"})
            continue
        require(spell["name_zh"] == name, f"{key}: deletion target no longer matches its approved name")
        counts = {field: spell[field] for field in SPELL_REFERENCE_COUNTS}
        require(all(type(count) is int and count >= 0 for count in counts.values()),
                f"{key}: invalid reference counts")
        core_schools = [{"id": row["id"], "name": row["name_zh"]} for row in schools
                        if row["main_spell_id"] == key]
        require(len(core_schools) == counts["core_references"], f"{key}: inconsistent core references")
        review.append({"id": key, "name": name, "revision": spell["version"],
                       "status": "blocked" if any(counts.values()) else "ready",
                       "references": counts, "core_schools": core_schools})
    return review


def spell_deletion_sql(review, spells):
    """One statement checks the whole deletion set before the first row can change."""
    def quote(value):
        return "'" + value.replace("'", "''") + "'"

    rows = []
    for item in review:
        if item["status"] == "ready":
            spell = spells[item["id"]]
            rows.append(f"({quote(item['id'])}, {int(spell['version'])}, {quote(spell['source_payload'])})")
    if not rows:
        return None
    return """-- Review-only SQL for the eligible v1.1 spell removals.
WITH planned(id, version, payload) AS (VALUES
  """ + ",\n  ".join(rows) + """
), eligible AS MATERIALIZED (
  SELECT NOT EXISTS (
    SELECT 1 FROM planned p
    LEFT JOIN definitions d ON d.kind = 'spell' AND d.id = p.id
    WHERE (d.id IS NOT NULL AND (d.version <> p.version OR d.payload <> p.payload))
       OR EXISTS (SELECT 1 FROM character_spells r WHERE r.spell_id = p.id)
       OR EXISTS (SELECT 1 FROM catalog_schools s WHERE s.main_spell_id = p.id)
       OR EXISTS (SELECT 1 FROM definition_links l WHERE l.target_kind = 'spell' AND l.target_id = p.id)
       OR EXISTS (SELECT 1 FROM character_profiles c
                  WHERE instr(',' || replace(COALESCE(c.source_spells, ''), ' ', '') || ',',
                              ',' || p.id || ',') > 0)
  ) AS ok
)
DELETE FROM definitions
WHERE kind = 'spell' AND id IN (SELECT id FROM planned) AND (SELECT ok FROM eligible)
RETURNING id;
"""


def belief_migration_plan(source, schools, definitions, legacy_holders):
    live_schools = index(schools, "id")
    changes, missing = [], []
    for row in source["學派目錄"]:
        key, target = row["school_id"], row["belief_id"]
        school = live_schools.get(key)
        if school is None:
            missing.append(key)
        elif school.get("belief_id") != target:
            current = school.get("belief_id")
            safe = current == LEGACY_HUMANISM and target in NEW_BELIEFS and not school["archived"]
            changes.append({
                "school_id": key, "school": row["school_name"], "from": current, "to": target,
                "version": school["version"], "status": "ready" if safe else "review",
            })
    return {
        "new_ids": sorted(NEW_BELIEFS - {row["id"] for row in definitions}),
        "occupied_ids": sorted(NEW_BELIEFS & {row["id"] for row in definitions}),
        "school_changes": changes,
        "missing_school_ids": sorted(missing),
        "legacy_holders": legacy_holders or 0,
    }


def compare(source, snapshot):
    require(isinstance(snapshot, list) and len(snapshot) == 9, "Expected nine SELECT results")
    for block in snapshot:
        require(block["success"] and block["meta"]["rows_written"] == 0, "Invalid read-only snapshot")
    classes, schools, spells, beliefs, archive, perks, characters, capacities, definitions = (
        block["results"] for block in snapshot
    )
    matches = {row["class_name"]: [live["id"] for live in classes
                                  if live["name_zh"] == row["class_name"]]
               for row in source["職業目錄"]}
    class_ids = {name: candidates[0] for name, candidates in matches.items() if len(candidates) == 1}
    current_spells = index(spells, "id")
    definition_keys = {(row["kind"], row["id"]) for row in definitions}
    occupied_ids = {row["id"] for row in definitions}
    require(set(current_spells) <= occupied_ids, "Catalogue snapshot and definition IDs differ")
    spell_ids = resolve_spell_ids(index(source["法術條文"], "行動資料既有spell_key"))
    source_spells = index(source["法術條文"], "行動資料既有spell_key")
    approved_additions = []
    for key, (new_id, school, name) in APPROVED_SPELL_IDS.items():
        if new_id in occupied_ids:
            existing = current_spells.get(new_id)
            occupants = [row["kind"] for row in definitions if row["id"] == new_id]
            require(occupants == ["spell"] and existing and not existing["archived"]
                    and json.loads(existing["source_payload"]) == approved_spell_document(source_spells[key]),
                    f"{key}: approved new ID {new_id} is already occupied")
        require(not any(live["id"] != new_id and live["school_id"] == school and live["name_zh"] == name
                        for live in spells),
                f"{key}: a spell with the same school and name now exists")
        approved_additions.append({"id": new_id, "school_id": school, "name": name,
                                   "status": "already_present" if new_id in occupied_ids else "insert"})
    fields = {
        "classes": (source["職業目錄"], index(classes, "id"),
                    lambda r: (class_ids.get(r["class_name"]), {
                        "name_zh": r["class_name"], "name_en": r["class_en"], "description": r["職業描述"]})),
        "schools": (source["學派目錄"], index(schools, "id"),
                    lambda r: (r["school_id"], {
                        "name_zh": r["school_name"], "name_en": r["school_en"],
                        "class_id": class_ids.get(r["class_name"]), "belief_id": r["belief_id"],
                        "main_spell_id": spell_ids[r["key_spell_key"]], "description": r["學派描述"],
                        "passive": r["passive_text"]})),
        "spells": (source["法術條文"], current_spells,
                   lambda r: (spell_ids[r["行動資料既有spell_key"]], {
                       "name_zh": r["法術名稱"], "name_en": r["英文名稱"], "school_id": r["學派 ID"],
                       "target": r["距離、目標與範圍"], "description": r["完整效果"]})),
        "beliefs": (source["信念目錄"], index(beliefs, "id"),
                    lambda r: (r["belief_id"], {"name": r["Name"], "title": r["Title"], "quote": r["Quote"]})),
        "info": (source["網站資訊頁"], index(archive, "id"),
                 lambda r: (r["system_id"], {"name": r["Name"], "content": r["Content"],
                                             "position": r["sort_order"]})),
    }
    changes = {}
    for kind, (workbook, live, project) in fields.items():
        rows = []
        considered = set()
        for row in workbook:
            key, proposed = project(row)
            if not key:
                continue
            considered.add(key)
            current = live.get(key)
            diff = field_diff(current or {}, {k: v for k, v in proposed.items() if v is not None})
            if diff or not current:
                rows.append({"id": key, "revision": current["version"] if current else None,
                             "archived": current["archived"] if current else None, "fields": diff})
        changes[kind] = {"review": rows, "absent_from_current_preserve": sorted(set(live) - considered)}
    deletions = spell_deletion_plan(current_spells, schools, definition_keys)
    changes["spells"]["absent_from_current_preserve"] = sorted(
        set(changes["spells"]["absent_from_current_preserve"]) - DELETED_SPELL_IDS.keys()
    )
    changes["spells"]["deletion_review"] = deletions
    changes["spells"]["guarded_deletion_sql"] = spell_deletion_sql(deletions, current_spells)
    changes["spells"]["approved_additions"] = approved_additions
    existing_schools = index(schools, "id")
    changes["schools"]["key_spell_review"] = [
        {
            "id": entry["id"],
            "name": existing_schools[entry["id"]]["name_zh"],
            "school_character_references": existing_schools[entry["id"]].get("character_references"),
            "spell_ids": entry["fields"]["main_spell_id"],
        }
        for entry in changes["schools"]["review"]
        if entry["id"] in existing_schools and "main_spell_id" in entry["fields"]
    ]

    class_perks = index(perks, "class_id", "level")
    perk_review = []
    for row in source["職業能力條文"]:
        class_id, level = class_ids.get(row["職業"]), row["等級"]
        if class_id and level in CORE_LEVELS:
            current = class_perks.get((class_id, level), {})
            diff = field_diff(current, {"description": row["規則條文"]})
            if diff:
                perk_review.append({"class_id": class_id, "level": level, "fields": diff})
    growth = index(source["角色成長"], "Level")
    name_by_id = {key: name for name, key in class_ids.items()}
    capacity_review = []
    for row in capacities:
        name = name_by_id.get(row["class_id"])
        level = capacity_int(row["level"])
        old = capacity_int(row["spell_slots"])
        base = growth.get(level, {}).get("基礎習得容量含Key")
        new = growth[level].get(name, base) if base is not None and name else None
        capacity_review.append({**row, "base": base,
                                "class_bonus": new - base if new is not None else None,
                                "new_capacity_before_adjustment": new,
                                "candidate_adjustment": old - new if old is not None and new is not None else None,
                                "over_new_capacity_before_adjustment": row["learned"] > new if new is not None else None,
                                "over_legacy_capacity": row["learned"] > old if old is not None else None})
    return {
        "class_candidates": matches,
        "new_belief_ids_in_live_catalog": sorted(NEW_BELIEFS & occupied_ids),
        "belief_migration": belief_migration_plan(source, schools, definitions, characters[0].get("legacy_humanism")),
        "info_adoption": info_adoption_plan(source, archive),
        "catalog": changes,
        "class_perk_review": perk_review,
        "character_counts": characters[0],
        "capacity_review_anonymous": capacity_review,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--snapshot", type=Path, help="Optional read-only D1 projection")
    args = parser.parse_args()
    try:
        digest, source = read_workbook(args.workbook)
        report = {
            "mode": "dry-run", "source_sha256": digest,
            "rows": {name: len(rows) for name, rows in source.items()},
            "approved_new_spell_ids": {
                key: {"id": new_id, "school_id": school, "name": name}
                for key, (new_id, school, name) in APPROVED_SPELL_IDS.items()
            },
            "manual_or_application_layer": sum(row["implementation_status"] == "manual_or_application_layer"
                                               for row in source["學派能力行動資料"]),
        }
        if args.snapshot:
            report["baseline_review"] = compare(source, json.loads(args.snapshot.read_text(encoding="utf-8-sig")))
        print(json.dumps(report, ensure_ascii=False, indent=2))
    except (KeyError, TypeError, ValueError, OSError) as error:
        print(f"CURRENT dry-run failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
