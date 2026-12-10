ALTER TABLE characters ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1
  CHECK (is_active IN (0, 1));

CREATE INDEX characters_campaign_active ON characters(campaign_id,is_active);

CREATE TABLE character_activation_events (
  operation_id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES characters(id),
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
  result_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
