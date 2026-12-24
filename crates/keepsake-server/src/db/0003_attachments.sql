CREATE TABLE attachments (
  user_id INTEGER NOT NULL REFERENCES vaults (user_id) ON DELETE CASCADE,
  id BLOB NOT NULL,
  chunk_count INTEGER NOT NULL,
  byte_len INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) STRICT, WITHOUT ROWID;
