-- Add versioned source tables. The existing Worker continues to use the existing catalogue.
CREATE TABLE ruleset_releases (
  ruleset_version TEXT PRIMARY KEY,
  source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64),
  UNIQUE (source_sha256)
) STRICT;

CREATE TABLE ruleset_content (
  ruleset_version TEXT NOT NULL REFERENCES ruleset_releases(ruleset_version),
  kind TEXT NOT NULL CHECK (kind IN (
    'rule', 'class', 'school', 'belief', 'growth', 'spell',
    'class_perk', 'class_entrance', 'school_perk', 'info'
  )),
  content_id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
  PRIMARY KEY (ruleset_version, kind, content_id)
) STRICT;

CREATE TABLE ruleset_links (
  ruleset_version TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  relation TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  PRIMARY KEY (ruleset_version, source_kind, source_id, relation, target_kind, target_id),
  FOREIGN KEY (ruleset_version, source_kind, source_id)
    REFERENCES ruleset_content(ruleset_version, kind, content_id),
  FOREIGN KEY (ruleset_version, target_kind, target_id)
    REFERENCES ruleset_content(ruleset_version, kind, content_id)
) STRICT;

CREATE TABLE ruleset_actions (
  ruleset_version TEXT NOT NULL,
  content_kind TEXT NOT NULL CHECK (content_kind IN ('spell', 'class_perk', 'school_perk')),
  content_id TEXT NOT NULL,
  action_key TEXT NOT NULL,
  action_role TEXT,
  actor TEXT,
  resource_owner TEXT NOT NULL,
  statistic_provider TEXT NOT NULL,
  ap_cost INTEGER NOT NULL CHECK (ap_cost >= 0),
  attack_quota INTEGER NOT NULL CHECK (attack_quota >= 0),
  cast_quota INTEGER NOT NULL CHECK (cast_quota >= 0),
  move_quota INTEGER NOT NULL CHECK (move_quota >= 0),
  ba_quota INTEGER NOT NULL CHECK (ba_quota >= 0),
  reaction_quota INTEGER NOT NULL CHECK (reaction_quota >= 0),
  wp_cost INTEGER CHECK (wp_cost IS NULL OR wp_cost >= 0),
  frequency_scope TEXT NOT NULL,
  frequency_limit INTEGER CHECK (frequency_limit IS NULL OR frequency_limit >= 0),
  cast_event TEXT,
  core_event TEXT,
  conditions TEXT CHECK (conditions IS NULL OR (json_valid(conditions) AND json_type(conditions) = 'object')),
  implementation_status TEXT,
  source_payload TEXT NOT NULL CHECK (json_valid(source_payload) AND json_type(source_payload) = 'object'),
  PRIMARY KEY (ruleset_version, content_kind, content_id, action_key),
  FOREIGN KEY (ruleset_version, content_kind, content_id)
    REFERENCES ruleset_content(ruleset_version, kind, content_id)
) STRICT;

CREATE TABLE ruleset_availability (
  ruleset_version TEXT NOT NULL REFERENCES ruleset_releases(ruleset_version),
  kind TEXT NOT NULL CHECK (kind IN ('class', 'school')),
  definition_id TEXT NOT NULL,
  selection_enabled INTEGER NOT NULL CHECK (selection_enabled IN (0, 1)),
  PRIMARY KEY (ruleset_version, kind, definition_id)
) STRICT;
