CREATE TABLE battle_sessions (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  ruleset_version TEXT NOT NULL,
  round INTEGER NOT NULL CHECK (round >= 1),
  phase TEXT NOT NULL CHECK (phase IN ('initiative', 'allies', 'enemies', 'settlement', 'ended')),
  initiative_dc INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  CHECK ((phase = 'ended') = (ended_at IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX one_open_battle_per_campaign ON battle_sessions(campaign_id) WHERE ended_at IS NULL;

CREATE TABLE battle_participants (
  battle_id TEXT NOT NULL REFERENCES battle_sessions(id),
  character_id TEXT NOT NULL REFERENCES characters(id),
  initiative_total INTEGER,
  opening_override INTEGER CHECK (opening_override IN (0, 1)),
  ap INTEGER NOT NULL DEFAULT 0 CHECK (ap >= 0),
  ba INTEGER NOT NULL DEFAULT 0 CHECK (ba >= 0),
  reaction INTEGER NOT NULL DEFAULT 1 CHECK (reaction >= 0),
  attack_quota INTEGER NOT NULL DEFAULT 0 CHECK (attack_quota >= 0),
  cast_quota INTEGER NOT NULL DEFAULT 0 CHECK (cast_quota >= 0),
  move_quota INTEGER NOT NULL DEFAULT 0 CHECK (move_quota >= 0),
  PRIMARY KEY (battle_id, character_id)
) STRICT;

CREATE TABLE battle_events (
  operation_id TEXT PRIMARY KEY,
  battle_id TEXT NOT NULL REFERENCES battle_sessions(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  round INTEGER NOT NULL CHECK (round >= 1),
  phase TEXT NOT NULL CHECK (phase IN ('initiative', 'allies', 'enemies', 'settlement', 'ended')),
  battle_version INTEGER NOT NULL CHECK (battle_version >= 0),
  request TEXT NOT NULL CHECK (json_valid(request) AND json_type(request) = 'object'),
  created_at INTEGER NOT NULL,
  UNIQUE (battle_id, battle_version)
) STRICT;
