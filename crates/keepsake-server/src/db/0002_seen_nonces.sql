CREATE TABLE seen_nonces (
  session_id BLOB NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  nonce BLOB NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  PRIMARY KEY (session_id, nonce)
) STRICT, WITHOUT ROWID;

CREATE INDEX seen_nonces_by_expiry ON seen_nonces (expires_at_ms);
