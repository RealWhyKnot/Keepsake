CREATE TABLE sign_in_setup (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  keys BLOB NOT NULL
) STRICT;

CREATE TABLE invites (
  code_hash BLOB PRIMARY KEY,
  expires_at_ms INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  sign_in BLOB NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
  id BLOB PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  device_name TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  last_seen_at_ms INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX sessions_by_user ON sessions (user_id);

CREATE TABLE vaults (
  user_id INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  header TEXT NOT NULL,
  header_rev INTEGER NOT NULL,
  latest_seq INTEGER NOT NULL,
  item_count INTEGER NOT NULL,
  stored_bytes INTEGER NOT NULL
) STRICT;

CREATE TABLE items (
  user_id INTEGER NOT NULL REFERENCES vaults (user_id) ON DELETE CASCADE,
  id BLOB NOT NULL,
  rev INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  blob BLOB NOT NULL
) STRICT;

CREATE UNIQUE INDEX items_by_id ON items (user_id, id);
CREATE UNIQUE INDEX items_by_seq ON items (user_id, seq);
