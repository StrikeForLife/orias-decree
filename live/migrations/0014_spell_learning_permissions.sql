CREATE TABLE character_spell_learning (
  character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  spell_id TEXT NOT NULL,
  PRIMARY KEY(character_id,spell_id)
) STRICT;
