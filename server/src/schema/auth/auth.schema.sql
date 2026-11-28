
-- ============================================
-- AUTHENTICATION SCHEMA
-- ============================================

CREATE SCHEMA IF NOT EXISTS auth;

-- ============================================
-- 1. SESSIONS TABLE
-- ============================================

CREATE TABLE auth.sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES users.users(id)
        ON DELETE CASCADE,

    device_name VARCHAR(150),

    user_agent TEXT,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    last_used_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    idle_expires_at TIMESTAMPTZ NOT NULL,

    absolute_expires_at TIMESTAMPTZ NOT NULL,

    revoked_at TIMESTAMPTZ,

    revoke_reason VARCHAR(100),

    CONSTRAINT sessions_status_check
        CHECK (status IN ('active', 'revoked', 'expired')),

    CONSTRAINT sessions_expiration_check
        CHECK (absolute_expires_at > created_at),

    CONSTRAINT sessions_idle_expiration_check
        CHECK (idle_expires_at <= absolute_expires_at),

    CONSTRAINT sessions_revocation_check
        CHECK (
            (status = 'revoked' AND revoked_at IS NOT NULL)
            OR
            (status <> 'revoked' AND revoked_at IS NULL)
        )
);

-- Find all sessions belonging to a user
CREATE INDEX sessions_user_id_idx
ON auth.sessions(user_id);

-- Find active sessions
CREATE INDEX sessions_active_user_idx
ON auth.sessions(user_id, last_used_at DESC)
WHERE status = 'active';


-- ============================================
-- 2. REFRESH TOKENS TABLE
-- ============================================

CREATE TABLE auth.refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    session_id UUID NOT NULL
        REFERENCES auth.sessions(id)
        ON DELETE CASCADE,

    -- SHA-256 hexadecimal digest, never plaintext
    token_hash CHAR(64) NOT NULL UNIQUE,

    status VARCHAR(20) NOT NULL DEFAULT 'active',

    issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    expires_at TIMESTAMPTZ NOT NULL,

    consumed_at TIMESTAMPTZ,

    replaced_by_id UUID
        REFERENCES auth.refresh_tokens(id)
        ON DELETE SET NULL,

    CONSTRAINT refresh_token_status_check
        CHECK (status IN ('active', 'used', 'revoked')),

    CONSTRAINT refresh_token_hash_check
        CHECK (token_hash ~ '^[a-f0-9]{64}$'),

    CONSTRAINT refresh_token_expiration_check
        CHECK (expires_at > issued_at),

    CONSTRAINT refresh_token_consumption_check
        CHECK (
            (status = 'used' AND consumed_at IS NOT NULL)
            OR
            (status <> 'used' AND consumed_at IS NULL)
        )
);

-- Only one active refresh token per session
CREATE UNIQUE INDEX refresh_tokens_one_active_per_session_idx
ON auth.refresh_tokens(session_id)
WHERE status = 'active';

-- Find token history belonging to a session
CREATE INDEX refresh_tokens_session_history_idx
ON auth.refresh_tokens(session_id, issued_at DESC);

-- Find token replacement relationships
CREATE INDEX refresh_tokens_replaced_by_idx
ON auth.refresh_tokens(replaced_by_id)
WHERE replaced_by_id IS NOT NULL;
