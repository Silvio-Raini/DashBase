-- One account, the operator, signs in with an email or a username. Earlier
-- releases left a second account behind when the configured email changed. The
-- account used last keeps its email, password and library as they are; the
-- others keep their rows but cannot sign in.
ALTER TABLE users
    ADD COLUMN username text,
    ADD COLUMN is_operator boolean NOT NULL DEFAULT false;

UPDATE users SET is_operator = true
WHERE id = (
    SELECT id FROM users WHERE deleted_at IS NULL
    ORDER BY (SELECT max(last_seen_at) FROM sessions WHERE user_id = users.id) DESC NULLS LAST, created_at DESC
    LIMIT 1
);

-- Two visitors who submit the first setup at once must not both succeed.
CREATE UNIQUE INDEX users_single_operator ON users (is_operator) WHERE is_operator AND deleted_at IS NULL;

CREATE TABLE passkeys (
    id text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name text NOT NULL,
    public_key bytea NOT NULL,
    algorithm integer NOT NULL,
    sign_count bigint NOT NULL,
    transports text[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz
);

CREATE INDEX passkeys_user ON passkeys (user_id, created_at);

CREATE TABLE passkey_challenges (
    challenge_hash text PRIMARY KEY,
    purpose text NOT NULL CHECK (purpose IN ('register', 'login')),
    user_id uuid REFERENCES users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
