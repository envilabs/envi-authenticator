-- The sync key, locked with a key that only the Envi password makes. A new device opens it right after signing in.
-- Without one, a new device needs a code from another device, or the recovery key.
ALTER TABLE accounts ADD COLUMN password TEXT;
-- 0 when the person wants new devices to need a code.
ALTER TABLE accounts ADD COLUMN password_on INTEGER NOT NULL DEFAULT 1;
