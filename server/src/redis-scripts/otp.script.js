
/*
|--------------------------------------------------------------------------
| 1. CREATE OTP SCRIPT
|--------------------------------------------------------------------------
|
| KEY:
| KEYS[1] = auth:email-otp:user:<userId>
|
| ARGV:
| 1 = challengeId
| 2 = otpHash
| 3 = encrypted OTP
| 4 = encryption IV
| 5 = encryption authTag
| 6 = current timestamp in milliseconds
| 7 = OTP TTL in milliseconds
| 8 = maximum OTP attempts
|
| Returns:
| {1, "CREATED", challengeId}
| {0, "EXISTS", existingChallengeId, existingStatus}
|--------------------------------------------------------------------------
*/

export const CREATE_OTP_SCRIPT = `
    local key = KEYS[1]

    local challengeId = ARGV[1]
    local otpHash = ARGV[2]
    local ciphertext = ARGV[3]
    local iv = ARGV[4]
    local authTag = ARGV[5]
    local now = tonumber(ARGV[6])
    local ttl = tonumber(ARGV[7])
    local maxAttempts = tonumber(ARGV[8])

    -- Check whether an active challenge already exists.
    if redis.call("EXISTS", key) == 1 then

        local existingExpiry = tonumber(
            redis.call("HGET", key, "expires_at") or "0"
        )

        if existingExpiry > now then

            local existingId =
                redis.call("HGET", key, "challenge_id")

            local existingStatus =
                redis.call("HGET", key, "status")

            return {
                0,
                "EXISTS",
                existingId,
                existingStatus
            }
        end

        -- Previous challenge is expired.
        redis.call("DEL", key)
    end

    -- Create the new OTP challenge.
    redis.call(
        "HSET",
        key,

        "challenge_id", challengeId,
        "otp_hash", otpHash,

        "otp_ciphertext", ciphertext,
        "otp_iv", iv,
        "otp_auth_tag", authTag,

        "attempts", 0,
        "max_attempts", maxAttempts,

        "status", "pending",

        "expires_at", now + ttl,
        "last_delivery_at", now,
        "send_count", 1
    )

    redis.call("PEXPIRE", key, ttl)

    return {
        1,
        "CREATED",
        challengeId
    }
`;


/*
|--------------------------------------------------------------------------
| 2. RESEND OTP SCRIPT
|--------------------------------------------------------------------------
|
| KEY:
| KEYS[1] = auth:email-otp:user:<userId>
|
| ARGV:
| 1 = current timestamp in milliseconds
| 2 = cooldown in milliseconds
| 3 = maximum allowed deliveries
| 4 = new deliveryId
|
| Returns:
| {1, "RESEND_ALLOWED", challengeId, deliveryId, sendCount}
| {0, "COOLDOWN", remainingMilliseconds}
| {0, "NO_CHALLENGE"}
| {0, "EXPIRED"}
| {0, "VERIFYING"}
| {0, "SEND_LIMIT"}
|--------------------------------------------------------------------------
*/

export const RESEND_OTP_SCRIPT = `
    local key = KEYS[1]

    local now = tonumber(ARGV[1])
    local cooldown = tonumber(ARGV[2])
    local maxSends = tonumber(ARGV[3])
    local deliveryId = ARGV[4]

    if redis.call("EXISTS", key) == 0 then
        return {0, "NO_CHALLENGE"}
    end

    local challengeId =
        redis.call("HGET", key, "challenge_id")

    local status =
        redis.call("HGET", key, "status")

    if status == "verifying" then
        return {0, "VERIFYING"}
    end

    if status ~= "pending" then
        return {0, "INVALID_STATUS"}
    end

    local expiresAt = tonumber(
        redis.call("HGET", key, "expires_at") or "0"
    )

    if expiresAt <= now then
        redis.call("DEL", key)
        return {0, "EXPIRED"}
    end

    local lastDelivery = tonumber(
        redis.call("HGET", key, "last_delivery_at") or "0"
    )

    local remaining = cooldown - (now - lastDelivery)

    if remaining > 0 then
        return {
            0,
            "COOLDOWN",
            remaining
        }
    end

    local sendCount = tonumber(
        redis.call("HGET", key, "send_count") or "0"
    )

    if sendCount >= maxSends then
        return {0, "SEND_LIMIT"}
    end

    sendCount = redis.call(
        "HINCRBY",
        key,
        "send_count",
        1
    )

    redis.call(
        "HSET",
        key,
        "last_delivery_at", now
    )

    return {
        1,
        "RESEND_ALLOWED",
        challengeId,
        deliveryId,
        sendCount
    }
`;


/*
|--------------------------------------------------------------------------
| 3. CLAIM EMAIL DELIVERY SCRIPT
|--------------------------------------------------------------------------
|
| KEYS:
| KEYS[1] = auth:email-otp:user:<userId>
| KEYS[2] = auth:otp-delivery:<deliveryId>
|
| ARGV:
| 1 = expected challengeId
| 2 = unique worker lock token
| 3 = current timestamp in milliseconds
| 4 = processing lease in milliseconds
| 5 = delivery record retention in milliseconds
|
| Returns:
| {1, "CLAIMED"}
| {0, "STALE_CHALLENGE"}
| {0, "EXPIRED"}
| {0, "CHALLENGE_NOT_PENDING"}
| {0, "ALREADY_SENT"}
| {0, "BUSY"}
|--------------------------------------------------------------------------
*/

export const CLAIM_DELIVERY_SCRIPT = `
    local challengeKey = KEYS[1]
    local deliveryKey = KEYS[2]

    local expectedChallengeId = ARGV[1]
    local lockToken = ARGV[2]
    local now = tonumber(ARGV[3])
    local leaseMs = tonumber(ARGV[4])
    local retentionMs = tonumber(ARGV[5])

    -- Validate the current challenge.
    if redis.call("EXISTS", challengeKey) == 0 then
        return {0, "STALE_CHALLENGE"}
    end

    local actualChallengeId =
        redis.call("HGET", challengeKey, "challenge_id")

    if actualChallengeId ~= expectedChallengeId then
        return {0, "STALE_CHALLENGE"}
    end

    local status =
        redis.call("HGET", challengeKey, "status")

    if status ~= "pending" then
        return {0, "CHALLENGE_NOT_PENDING"}
    end

    local expiresAt = tonumber(
        redis.call("HGET", challengeKey, "expires_at") or "0"
    )

    if expiresAt <= now then
        return {0, "EXPIRED"}
    end

    -- Check delivery state.
    local deliveryStatus =
        redis.call("HGET", deliveryKey, "status")

    if deliveryStatus == "sent" then
        return {0, "ALREADY_SENT"}
    end

    if deliveryStatus == "processing" then

        local lockUntil = tonumber(
            redis.call("HGET", deliveryKey, "lock_until") or "0"
        )

        if lockUntil > now then
            return {0, "BUSY"}
        end

        -- Previous worker lease expired.
        -- A new worker may take over.
    end

    -- Acquire delivery ownership.
    redis.call(
        "HSET",
        deliveryKey,

        "status", "processing",
        "challenge_id", expectedChallengeId,
        "lock_token", lockToken,
        "lock_until", now + leaseMs,
        "started_at", now
    )

    redis.call("PEXPIRE", deliveryKey, retentionMs)

    return {1, "CLAIMED"}
`;


/*
|--------------------------------------------------------------------------
| 4. MARK DELIVERY AS SENT
|--------------------------------------------------------------------------
|
| KEY:
| KEYS[1] = auth:otp-delivery:<deliveryId>
|
| ARGV:
| 1 = worker lock token
| 2 = current timestamp
| 3 = record retention in milliseconds
|
| Only the current lock owner can mark delivery as sent.
|--------------------------------------------------------------------------
*/

export const MARK_DELIVERY_SENT_SCRIPT = `
    local key = KEYS[1]

    local lockToken = ARGV[1]
    local now = ARGV[2]
    local retentionMs = tonumber(ARGV[3])

    if redis.call("EXISTS", key) == 0 then
        return 0
    end

    local status = redis.call("HGET", key, "status")
    local currentToken = redis.call("HGET", key, "lock_token")

    if status ~= "processing" or currentToken ~= lockToken then
        return 0
    end

    redis.call(
        "HSET",
        key,
        "status", "sent",
        "sent_at", now
    )

    redis.call(
        "HDEL",
        key,
        "lock_token",
        "lock_until"
    )

    redis.call("PEXPIRE", key, retentionMs)

    return 1
`;


/*
|--------------------------------------------------------------------------
| 5. RELEASE FAILED DELIVERY
|--------------------------------------------------------------------------
|
| KEY:
| KEYS[1] = auth:otp-delivery:<deliveryId>
|
| ARGV:
| 1 = worker lock token
| 2 = record retention in milliseconds
|
| Mark as retryable only if this worker still owns the delivery.
|--------------------------------------------------------------------------
*/

export const RELEASE_DELIVERY_SCRIPT = `
    local key = KEYS[1]

    local lockToken = ARGV[1]
    local retentionMs = tonumber(ARGV[2])

    if redis.call("EXISTS", key) == 0 then
        return 0
    end

    local status = redis.call("HGET", key, "status")
    local currentToken = redis.call("HGET", key, "lock_token")

    if status ~= "processing" or currentToken ~= lockToken then
        return 0
    end

    redis.call(
        "HSET",
        key,
        "status", "retryable"
    )

    redis.call(
        "HDEL",
        key,
        "lock_token",
        "lock_until"
    )

    redis.call("PEXPIRE", key, retentionMs)

    return 1
`;


/*
|--------------------------------------------------------------------------
| 6. VERIFY OTP SCRIPT
|--------------------------------------------------------------------------
|
| KEY:
| KEYS[1] = auth:email-otp:user:<userId>
|
| IMPORTANT:
| The HMAC comparison happens in Node.js using timingSafeEqual.
| Lua handles the atomic state transition and attempt count.
|
| ARGV:
| 1 = expected challengeId
| 2 = current timestamp in milliseconds
| 3 = verification claim token
| 4 = verification lease in milliseconds
| 5 = match result: "1" or "0"
|
| Returns:
| {1, "CLAIMED"}
| {0, "MISSING"}
| {0, "STALE_CHALLENGE"}
| {0, "EXPIRED"}
| {0, "LOCKED"}
| {0, "BUSY"}
| {0, "INVALID", attemptsRemaining}
| {0, "MAX_ATTEMPTS"}
|--------------------------------------------------------------------------
*/

export const VERIFY_OTP_SCRIPT = `
    local key = KEYS[1]

    local expectedChallengeId = ARGV[1]
    local now = tonumber(ARGV[2])
    local claimToken = ARGV[3]
    local leaseMs = tonumber(ARGV[4])
    local isMatch = ARGV[5]

    if redis.call("EXISTS", key) == 0 then
        return {0, "MISSING"}
    end

    local challengeId =
        redis.call("HGET", key, "challenge_id")

    if challengeId ~= expectedChallengeId then
        return {0, "STALE_CHALLENGE"}
    end

    local expiresAt = tonumber(
        redis.call("HGET", key, "expires_at") or "0"
    )

    if expiresAt <= now then
        redis.call("DEL", key)
        return {0, "EXPIRED"}
    end

    local status = redis.call("HGET", key, "status")

    if status == "locked" then
        return {0, "LOCKED"}
    end

    if status == "verifying" then

        local leaseUntil = tonumber(
            redis.call("HGET", key, "verification_lease_until") or "0"
        )

        if leaseUntil > now then
            return {0, "BUSY"}
        end

        -- Previous verification owner no longer has a valid lease.
        -- A new claim may be acquired.
    elseif status ~= "pending" then
        return {0, "INVALID_STATUS"}
    end

    local attempts = tonumber(
        redis.call("HGET", key, "attempts") or "0"
    )

    local maxAttempts = tonumber(
        redis.call("HGET", key, "max_attempts") or "5"
    )

    if attempts >= maxAttempts then
        redis.call("HSET", key, "status", "locked")
        return {0, "MAX_ATTEMPTS"}
    end

    -- Wrong OTP: increment attempts atomically.
    if isMatch ~= "1" then

        attempts = redis.call(
            "HINCRBY",
            key,
            "attempts",
            1
        )

        if attempts >= maxAttempts then

            redis.call(
                "HSET",
                key,
                "status", "locked"
            )

            redis.call(
                "HDEL",
                key,
                "otp_ciphertext",
                "otp_iv",
                "otp_auth_tag"
            )

            return {0, "MAX_ATTEMPTS"}
        end

        return {
            0,
            "INVALID",
            maxAttempts - attempts
        }
    end

    -- Correct OTP: claim the verification operation.
    redis.call(
        "HSET",
        key,

        "status", "verifying",
        "verification_claim_id", claimToken,
        "verification_lease_until", now + leaseMs
    )

    return {1, "CLAIMED"}
`;


/*
|--------------------------------------------------------------------------
| 7. RELEASE VERIFICATION CLAIM
|--------------------------------------------------------------------------
|
| KEY:
| KEYS[1] = auth:email-otp:user:<userId>
|
| ARGV:
| 1 = expected challengeId
| 2 = verification claim token
|
| Used when PostgreSQL activation fails.
|--------------------------------------------------------------------------
*/

export const RELEASE_VERIFICATION_SCRIPT = `
    local key = KEYS[1]

    local expectedChallengeId = ARGV[1]
    local claimToken = ARGV[2]

    if redis.call("EXISTS", key) == 0 then
        return 0
    end

    local challengeId =
        redis.call("HGET", key, "challenge_id")

    local status =
        redis.call("HGET", key, "status")

    local currentClaim =
        redis.call("HGET", key, "verification_claim_id")

    if
        challengeId ~= expectedChallengeId or
        status ~= "verifying" or
        currentClaim ~= claimToken
    then
        return 0
    end

    -- Restore pending state.
    redis.call(
        "HSET",
        key,
        "status", "pending"
    )

    redis.call(
        "HDEL",
        key,
        "verification_claim_id",
        "verification_lease_until"
    )

    return 1
`;


/*
|--------------------------------------------------------------------------
| 8. DELETE VERIFIED CHALLENGE
|--------------------------------------------------------------------------
|
| KEY:
| KEYS[1] = auth:email-otp:user:<userId>
|
| ARGV:
| 1 = expected challengeId
| 2 = verification claim token
|
| Called only AFTER PostgreSQL successfully activates the user.
|--------------------------------------------------------------------------
*/

export const DELETE_VERIFICATION_SCRIPT = `
    local key = KEYS[1]

    local expectedChallengeId = ARGV[1]
    local claimToken = ARGV[2]

    if redis.call("EXISTS", key) == 0 then
        return 0
    end

    local challengeId =
        redis.call("HGET", key, "challenge_id")

    local status =
        redis.call("HGET", key, "status")

    local currentClaim =
        redis.call("HGET", key, "verification_claim_id")

    if
        challengeId ~= expectedChallengeId or
        status ~= "verifying" or
        currentClaim ~= claimToken
    then
        return 0
    end

    redis.call("DEL", key)

    return 1
`;
