-- A receipt fixes the roster on the first successful party rest, including an empty roster.
CREATE TABLE party_rest_requests (
  operation_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  duration TEXT NOT NULL CHECK (duration IN ('short', 'long')),
  member_count INTEGER NOT NULL CHECK (member_count >= 0),
  rested_count INTEGER NOT NULL CHECK (rested_count >= 0 AND rested_count <= member_count),
  created_at INTEGER NOT NULL
) STRICT;
