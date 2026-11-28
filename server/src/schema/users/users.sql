
-- Create a dedicated schema for users management
CREATE SCHEMA IF NOT EXISTS users;

-- Create users table
CREATE TABLE users.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    full_name VARCHAR(120) NOT NULL,

    email VARCHAR(254) NOT NULL,

    -- Store only an Argon2id encoded password hash.
    password_hash TEXT NOT NULL,

    -- Account lifecycle
    account_status VARCHAR(24) NOT NULL DEFAULT 'pending_verification',

    -- Email verification
    email_verified_at TIMESTAMPTZ,

    -- Security and audit timestamps
    password_changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Constraints
    CONSTRAINT users_name_not_empty
        CHECK (length(trim(full_name)) > 0),

    CONSTRAINT users_email_not_empty
        CHECK (email = trim(email) AND email <> ''),

    CONSTRAINT users_password_hash_not_empty
        CHECK (length(password_hash) > 0),

    CONSTRAINT users_account_status_check
        CHECK (
            account_status IN ( 
                'pending_verification',
                'active',
                'suspended',
                'disabled'
            )
        )
);

-- Case-insensitive email uniqueness
CREATE UNIQUE INDEX users_email_unique_idx
ON users.users (LOWER(email));
