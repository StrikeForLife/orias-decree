export const selectionKinds = ['class', 'school'];

// Queries use d for the definition and b for its legacy belief projection.
export const beliefName = `COALESCE(NULLIF(json_extract(d.payload,'$."Name (Chinese)"'),''),b.name)`;
export const beliefTitle = `COALESCE(json_extract(d.payload,'$."Title (Chinese)"'),b.title)`;

// Runtime decisions take precedence over the imported defaults. With neither,
// a legacy entry retains its previous open status.
export const enabledAt = (alias) => `COALESCE((
  SELECT f.enabled FROM catalog_selection_flags f WHERE f.kind=${alias}.kind AND f.id=${alias}.id
), (
  SELECT a.selection_enabled FROM ruleset_availability a
  WHERE a.ruleset_version='1.1' AND a.kind=${alias}.kind AND a.definition_id=${alias}.id
),1)`;
