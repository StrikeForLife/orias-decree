-- The published page remains owner-editable. This link adds CURRENT metadata only after adoption.
CREATE TABLE archive_info_ruleset (
  info_id TEXT PRIMARY KEY REFERENCES archive_info(id) ON DELETE CASCADE,
  ruleset_version TEXT NOT NULL REFERENCES ruleset_releases(ruleset_version)
) STRICT;
