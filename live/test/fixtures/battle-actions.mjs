export function addBattleActions(db) {
  db.exec(`
    INSERT INTO ruleset_releases VALUES ('1.1',printf('%064d',1));
    INSERT INTO ruleset_content VALUES
      ('1.1','spell','test-cast','{"法術名稱":"測試風擊"}'),
      ('1.1','spell','test-reaction','{"法術名稱":"測試反應"}'),
      ('1.1','spell','test-unlearned','{"法術名稱":"未習得法術"}'),
      ('1.1','school','wind','{}'),
      ('1.1','school_perk','wind:4','{"能力名稱":"測試技藝","等級":4}'),
      ('1.1','school_perk','wind:8','{"能力名稱":"測試奧義","等級":8}');
    INSERT INTO ruleset_links VALUES
      ('1.1','school_perk','wind:4','school','school','wind'),
      ('1.1','school_perk','wind:8','school','school','wind');
    INSERT INTO character_spells VALUES ('hero','test-cast'),('hero','test-reaction');
    INSERT INTO ruleset_actions VALUES
      ('1.1','spell','test-cast','cast','primary','caster','caster','caster',
       1,1,1,0,0,0,NULL,'per_activation',NULL,'normal_cast','none',NULL,NULL,'{"action_name":"施放"}'),
      ('1.1','spell','test-reaction','cast','primary','caster','caster','caster',
       0,0,0,0,0,1,NULL,'per_activation',NULL,'normal_cast','none',NULL,NULL,'{"action_name":"施放"}'),
      ('1.1','spell','test-unlearned','cast','primary','caster','caster','caster',
       1,0,1,0,0,0,NULL,'per_activation',NULL,'normal_cast','none',NULL,NULL,'{"action_name":"施放"}'),
      ('1.1','school_perk','wind:4','activate','primary','caster','caster','caster',
       1,0,0,0,0,0,0,'per_short_rest',1,'none','none',NULL,'structured_costs_only','{"action_name":"啟動"}'),
      ('1.1','school_perk','wind:8','activate','primary','caster','caster','caster',
       1,0,1,0,0,0,1,'per_long_rest',1,'none','none',
       '{"wp_owner":"caster","wp_timing":"activation"}','structured_costs_only','{"action_name":"啟動奧義"}'),
      ('1.1','school_perk','wind:8','follow','follow_up','recipient','recipient','caster',
       0,0,0,0,0,1,0,'per_activation',NULL,'none','none',NULL,'structured_costs_only','{"action_name":"隊友跟進"}');
  `);
}
