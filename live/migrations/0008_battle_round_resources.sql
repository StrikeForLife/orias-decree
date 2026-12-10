-- JSON records round grants, usage, and corrections. The six original columns retain remaining balances.
ALTER TABLE battle_participants ADD COLUMN round_resources TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(round_resources) AND json_type(round_resources) = 'object');

ALTER TABLE battle_events ADD COLUMN result TEXT
  CHECK (result IS NULL OR (json_valid(result) AND json_type(result) = 'object'));
