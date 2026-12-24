CREATE TABLE account_keys (
  user_id INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  exchange_public BLOB NOT NULL,
  signing_public BLOB NOT NULL,
  sealed_private BLOB NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE shared_vaults (
  id BLOB PRIMARY KEY,
  epoch INTEGER NOT NULL,
  name_blob BLOB NOT NULL,
  latest_seq INTEGER NOT NULL,
  item_count INTEGER NOT NULL,
  stored_bytes INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE shared_members (
  vault_id BLOB NOT NULL REFERENCES shared_vaults (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  epoch INTEGER NOT NULL,
  sender_username TEXT NOT NULL,
  sender_signing_public BLOB NOT NULL,
  ephemeral_public BLOB NOT NULL,
  wrapped_key BLOB NOT NULL,
  signature BLOB NOT NULL,
  added_at_ms INTEGER NOT NULL,
  PRIMARY KEY (vault_id, user_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX shared_members_by_user ON shared_members (user_id);

CREATE TABLE shared_items (
  vault_id BLOB NOT NULL REFERENCES shared_vaults (id) ON DELETE CASCADE,
  id BLOB NOT NULL,
  rev INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  blob BLOB NOT NULL
) STRICT;

CREATE UNIQUE INDEX shared_items_by_id ON shared_items (vault_id, id);
CREATE UNIQUE INDEX shared_items_by_seq ON shared_items (vault_id, seq);
