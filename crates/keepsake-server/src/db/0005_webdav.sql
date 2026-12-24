CREATE TABLE webdav_access (
  user_id INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  salt BLOB NOT NULL,
  password_hash BLOB NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE keepass_files (
  user_id INTEGER PRIMARY KEY REFERENCES vaults (user_id) ON DELETE CASCADE,
  etag TEXT NOT NULL,
  byte_len INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;
