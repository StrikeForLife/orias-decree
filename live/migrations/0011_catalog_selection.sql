CREATE TABLE catalog_selection_flags (
  kind TEXT NOT NULL CHECK (kind IN ('class','school')),
  id TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  PRIMARY KEY(kind,id),
  FOREIGN KEY(kind,id) REFERENCES definitions(kind,id) ON DELETE CASCADE
) STRICT;

-- One-time compatibility mapping. Keep original names and IDs intact.
INSERT INTO catalog_selection_flags(kind,id,enabled)
SELECT kind,id,0 FROM definitions
WHERE (kind='class' AND instr(COALESCE(json_extract(payload,'$."Class Name (Chinese)"'),''),'未開放')>0)
   OR (kind='school' AND instr(COALESCE(json_extract(payload,'$."School Name (Chinese)"'),''),'未開放')>0);
