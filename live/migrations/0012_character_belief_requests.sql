CREATE TABLE character_belief_requests (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES characters(id),
  belief_id TEXT NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(id),
  requested_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied')),
  decided_by TEXT REFERENCES users(id),
  decided_at INTEGER
) STRICT;
CREATE UNIQUE INDEX one_pending_belief_request
  ON character_belief_requests(character_id,belief_id) WHERE status='pending';
