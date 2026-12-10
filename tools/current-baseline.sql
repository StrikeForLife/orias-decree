SELECT c.id, c.name_zh, c.name_en, c.description, d.version, d.archived
FROM catalog_classes c JOIN definitions d ON d.kind = 'class' AND d.id = c.id
ORDER BY c.id;

SELECT c.id, c.name_zh, c.name_en, c.class_id, c.belief_id, c.main_spell_id, c.passive,
       c.description, d.version, d.archived,
       (SELECT COUNT(*) FROM character_profiles p WHERE p.school_id=c.id) AS character_references
FROM catalog_schools c JOIN definitions d ON d.kind = 'school' AND d.id = c.id
ORDER BY c.id;

SELECT c.id, c.name_zh, c.name_en, c.school_id, c.action_type, c.target, c.exclusive,
       c.description, d.version, d.archived, d.payload AS source_payload,
       (SELECT COUNT(*) FROM character_spells r WHERE r.spell_id = c.id) AS learned_references,
       (SELECT COUNT(*) FROM catalog_schools s WHERE s.main_spell_id = c.id) AS core_references,
       (SELECT COUNT(*) FROM definition_links l
        WHERE l.target_kind = 'spell' AND l.target_id = c.id) AS definition_references,
       (SELECT COUNT(*) FROM character_profiles p
        WHERE instr(',' || replace(COALESCE(p.source_spells, ''), ' ', '') || ',', ',' || c.id || ',') > 0
       ) AS legacy_sheet_references
FROM catalog_spells c JOIN definitions d ON d.kind = 'spell' AND d.id = c.id
ORDER BY c.id;

SELECT c.id, c.name, c.title, c.quote, c.enabled, d.version, d.archived
FROM catalog_beliefs c JOIN definitions d ON d.kind = 'beliefs' AND d.id = c.id
ORDER BY c.id;

SELECT id, name, content, position, version, archived FROM archive_info ORDER BY id;

SELECT class_id, level, description FROM class_perks ORDER BY class_id, level;

SELECT COUNT(*) AS character_count,
       SUM(CASE WHEN b.id IS NULL THEN 1 ELSE 0 END) AS no_base_stats,
       SUM(CASE WHEN EXISTS (
         SELECT 1 FROM character_beliefs r WHERE r.character_id = p.id AND r.belief_id = 'e9ba87fb'
       ) THEN 1 ELSE 0 END) AS legacy_humanism
FROM character_profiles p LEFT JOIN character_base_stats b ON b.id = p.id;

SELECT p.level, p.class_id, p.spell_slots, COUNT(s.spell_id) AS learned
FROM character_profiles p LEFT JOIN character_spells s ON s.character_id = p.id
GROUP BY p.id
ORDER BY p.level, p.class_id, p.spell_slots, learned;

SELECT kind, id FROM definitions ORDER BY kind, id;
