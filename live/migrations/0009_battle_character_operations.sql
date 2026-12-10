CREATE TABLE battle_character_operations (
  sequence INTEGER PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE REFERENCES operations(id) ON DELETE CASCADE,
  battle_id TEXT NOT NULL REFERENCES battle_sessions(id),
  battle_version INTEGER NOT NULL,
  round INTEGER NOT NULL,
  phase TEXT NOT NULL
) STRICT;

CREATE INDEX battle_character_operations_timeline
  ON battle_character_operations(battle_id,battle_version);

-- Link only at commit time. Existing operations have no reliable encounter attribution.
CREATE TRIGGER battle_character_operation_insert AFTER INSERT ON operations
WHEN json_valid(NEW.request)
BEGIN
  INSERT INTO battle_character_operations(operation_id,battle_id,battle_version,round,phase)
  SELECT NEW.id,b.id,b.version,b.round,b.phase
  FROM characters c JOIN campaigns p ON p.id=c.campaign_id AND p.active=1
  JOIN battle_sessions b ON b.campaign_id=p.id AND b.ended_at IS NULL
  JOIN battle_participants n ON n.battle_id=b.id AND n.character_id=c.id
  WHERE c.id=NEW.character_id AND (
    json_extract(NEW.request,'$.kind') IN ('damage','temp','settle','stop','stabilize','deathSave','adjust')
    OR (json_extract(NEW.request,'$.kind')='rest'
      AND COALESCE(json_extract(NEW.before_state,'$.dead'),0)=0
      AND COALESCE(json_extract(NEW.before_state,'$.exhaustion'),0)<6)
    OR (json_extract(NEW.request,'$.kind')='undo' AND EXISTS (
      SELECT 1 FROM battle_character_operations original
      WHERE original.operation_id=json_extract(NEW.request,'$.of') AND original.battle_id=b.id
    ))
  );
END;
