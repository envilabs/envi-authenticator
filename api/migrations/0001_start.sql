-- One row for each person who syncs. The server can't open anything here.
CREATE TABLE accounts (
  user_id TEXT PRIMARY KEY,
  -- Which set of codes this is. Starting over makes a new one, so an old computer can't mix the two.
  name TEXT NOT NULL,
  -- The sync key, locked with the recovery key.
  recovery TEXT NOT NULL,
  -- Goes up with every change.
  place INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE items (
  user_id TEXT NOT NULL REFERENCES accounts (user_id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  sealed TEXT NOT NULL,
  -- The account's place when this was last changed.
  place INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) STRICT, WITHOUT ROWID;
CREATE INDEX items_by_place ON items (user_id, place);

-- New computers waiting to be let in. Each lasts ten minutes.
CREATE TABLE joins (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  -- Lets an old computer tell which code belongs to this request.
  proof TEXT NOT NULL,
  -- The sync key, locked with that code.
  answer TEXT,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
) STRICT, WITHOUT ROWID;
