CREATE TABLE battle_duplex (
  id TEXT PRIMARY KEY,
  battle_id TEXT NOT NULL REFERENCES battle_sessions(id),
  recipient_id TEXT NOT NULL REFERENCES characters(id),
  spell_name TEXT NOT NULL,
  source_name TEXT NOT NULL,
  dc INTEGER NOT NULL,
  intelligence INTEGER NOT NULL,
  mode TEXT NOT NULL,
  expires_round INTEGER,
  activated INTEGER NOT NULL DEFAULT 0 CHECK(activated IN (0,1))
) STRICT;
CREATE INDEX battle_duplex_recipient ON battle_duplex(battle_id,recipient_id);
