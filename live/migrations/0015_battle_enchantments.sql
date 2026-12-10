CREATE TABLE battle_enchantments (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  battle_id TEXT NOT NULL REFERENCES battle_sessions(id),
  source_id TEXT NOT NULL REFERENCES characters(id),
  recipient_id TEXT NOT NULL REFERENCES characters(id),
  spell_id TEXT NOT NULL,
  spell_name TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_dc INTEGER NOT NULL,
  source_int INTEGER NOT NULL,
  mode TEXT NOT NULL,
  action_cost TEXT NOT NULL CHECK(action_cost IN ('ap','ba')),
  expires_round INTEGER,
  status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','used','discarded'))
) STRICT;
CREATE INDEX battle_enchantments_recipient ON battle_enchantments(campaign_id,recipient_id,status);
CREATE INDEX battle_enchantments_source ON battle_enchantments(campaign_id,source_id,status);
