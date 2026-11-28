import crypto from "node:crypto";
import { redisClient } from "../configs/redis.js";

import {
    generateOtp,
    hashOtp,
    verifyOtp,
    encryptOtp,
    decryptOtp
} from "../utils/otp.js";

import {
    CREATE_OTP_SCRIPT,
    RESEND_OTP_SCRIPT,
    CLAIM_DELIVERY_SCRIPT,
    MARK_DELIVERY_SENT_SCRIPT,
    RELEASE_DELIVERY_SCRIPT,
    VERIFY_OTP_SCRIPT,
    RELEASE_VERIFICATION_SCRIPT,
    DELETE_VERIFICATION_SCRIPT
} from "../redis-scripts/otp.script.js";

// ==========================================
// CONFIGURATION
// ==========================================

const OTP_TTL_MS = 10 * 60 * 1000;

const OTP_MAX_ATTEMPTS = 5;

const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

const OTP_MAX_DELIVERIES = 5;

const DELIVERY_LEASE_MS = 60 * 1000;

const DELIVERY_RECORD_TTL_MS = 24 * 60 * 60 * 1000;

const VERIFICATION_LEASE_MS = 60 * 1000;

// ==========================================
// REDIS KEY HELPERS
// ==========================================

const getOtpKey = (userId) => {
    return `auth:email-otp:user:${userId}`;
};

const getDeliveryKey = (deliveryId) => {
    return `auth:otp-delivery:${deliveryId}`;
};

// ==========================================
// 1. CREATE OTP
// ==========================================

export const createOtp = async (userId) => {

    const challengeId = crypto.randomUUID();
    const deliveryId = crypto.randomUUID();

    const otp = generateOtp();

    const otpHash = hashOtp(userId, otp);

    const encryptedOtp = encryptOtp(otp);

    const now = Date.now();

    const result = await redisClient.eval(
        CREATE_OTP_SCRIPT,
        1,

        getOtpKey(userId),

        challengeId,
        otpHash,
        encryptedOtp.ciphertext,
        encryptedOtp.iv,
        encryptedOtp.authTag,
        String(now),
        String(OTP_TTL_MS),
        String(OTP_MAX_ATTEMPTS)
    );

    const [created, status, existingChallengeId] = result;

    // Another request already created this user's challenge.
    if (Number(created) === 0) {
        return {
            created: false,
            reason: status,
            challengeId: existingChallengeId
        };
    }

    return {
        created: true,
        challengeId,
        deliveryId
    };
};

// ==========================================
// 2. RESEND EXISTING OTP
// ==========================================

export const resendOtp = async (userId) => {

    const deliveryId = crypto.randomUUID();

    const result = await redisClient.eval(
        RESEND_OTP_SCRIPT,
        1,

        getOtpKey(userId),

        String(Date.now()),
        String(OTP_RESEND_COOLDOWN_MS),
        String(OTP_MAX_DELIVERIES),
        deliveryId
    );

    const [
        allowed,
        status,
        challengeId,
        returnedDeliveryId,
        sendCount
    ] = result;

    if (Number(allowed) !== 1) {
        return {
            allowed: false,
            reason: status,
            retryAfterMs:
                status === "COOLDOWN" ? Number(challengeId) : undefined
        };
    }

    return {
        allowed: true,
        challengeId,
        deliveryId: returnedDeliveryId,
        sendCount: Number(sendCount)
    };
};

// ==========================================
// 3. CLAIM EMAIL DELIVERY
// ==========================================

export const claimEmailDelivery = async ({
    userId,
    challengeId,
    deliveryId
}) => {

    const lockToken = crypto.randomUUID();

    const result = await redisClient.eval(
        CLAIM_DELIVERY_SCRIPT,
        2,

        getOtpKey(userId),
        getDeliveryKey(deliveryId),

        challengeId,
        lockToken,
        String(Date.now()),
        String(DELIVERY_LEASE_MS),
        String(DELIVERY_RECORD_TTL_MS)
    );

    const [claimed, status] = result;

    if (Number(claimed) !== 1) {
        return {
            claimed: false,
            reason: status
        };
    }

    return {
        claimed: true,
        lockToken
    };
};

// ==========================================
// 4. GET OTP FOR EMAIL DELIVERY
// ==========================================

export const getOtpForDelivery = async ({
    userId,
    challengeId
}) => {

    const key = getOtpKey(userId);

    const challenge = await redisClient.hgetall(key);

    if (!challenge || Object.keys(challenge).length === 0) {
        throw new Error("OTP challenge not found");
    }

    if (challenge.challenge_id !== challengeId) {
        throw new Error("OTP challenge is no longer active");
    }

    if (challenge.status !== "pending") {
        throw new Error("OTP challenge is not pending");
    }

    if (Number(challenge.expires_at) <= Date.now()) {
        throw new Error("OTP challenge has expired");
    }

    if (
        !challenge.otp_ciphertext ||
        !challenge.otp_iv ||
        !challenge.otp_auth_tag
    ) {
        throw new Error("Encrypted OTP is unavailable");
    }

    return decryptOtp({
        ciphertext: challenge.otp_ciphertext,
        iv: challenge.otp_iv,
        authTag: challenge.otp_auth_tag
    });
};

// ==========================================
// 5. MARK EMAIL AS SENT
// ==========================================

export const markEmailSent = async ({
    deliveryId,
    lockToken
}) => {

    const result = await redisClient.eval(
        MARK_DELIVERY_SENT_SCRIPT,
        1,

        getDeliveryKey(deliveryId),

        lockToken,
        String(Date.now()),
        String(DELIVERY_RECORD_TTL_MS)
    );

    return Number(result) === 1;
};

// ==========================================
// 6. RELEASE FAILED EMAIL DELIVERY
// ==========================================

export const releaseEmailDelivery = async ({
    deliveryId,
    lockToken
}) => {

    const result = await redisClient.eval(
        RELEASE_DELIVERY_SCRIPT,
        1,

        getDeliveryKey(deliveryId),

        lockToken,
        String(DELIVERY_RECORD_TTL_MS)
    );

    return Number(result) === 1;
};

// ==========================================
// 7. VERIFY OTP AND CLAIM CHALLENGE
// ==========================================

export const verifyOtpChallenge = async ({
    userId,
    submittedOtp
}) => {

    const key = getOtpKey(userId);

    // Read the current challenge.
    const challenge = await redisClient.hgetall(key);

    if (!challenge || Object.keys(challenge).length === 0) {
        return {
            success: false,
            reason: "MISSING"
        };
    }

    const challengeId = challenge.challenge_id;

    if (
        !challenge.otp_hash ||
        !challengeId ||
        !["pending", "locked", "verifying"].includes(challenge.status)
    ) {
        return {
            success: false,
            reason: "INVALID_STATUS"
        };
    }

    // Compare HMAC hashes in Node.js using timingSafeEqual.
    const isMatch = verifyOtp(
        userId,
        submittedOtp,
        challenge.otp_hash
    );

    // A unique token identifies this verification attempt.
    const claimToken = crypto.randomUUID();

    // Lua atomically checks status and claims the challenge.
    const result = await redisClient.eval(
        VERIFY_OTP_SCRIPT,
        1,

        key,

        challengeId,
        String(Date.now()),
        claimToken,
        String(VERIFICATION_LEASE_MS),
        isMatch ? "1" : "0"
    );

    const [success, status, attemptsRemaining] = result;

    if (Number(success) !== 1) {
        return {
            success: false,
            reason: status,
            attemptsRemaining:
                attemptsRemaining !== undefined
                    ? Number(attemptsRemaining)
                    : undefined
        };
    }

    return {
        success: true,
        challengeId,
        claimToken
    };
};

// ==========================================
// 8. RELEASE VERIFICATION CLAIM
// ==========================================

export const releaseVerification = async ({
    userId,
    challengeId,
    claimToken
}) => {

    const result = await redisClient.eval(
        RELEASE_VERIFICATION_SCRIPT,
        1,

        getOtpKey(userId),

        challengeId,
        claimToken
    );

    return Number(result) === 1;
};

// ==========================================
// 9. COMPLETE VERIFICATION
// ==========================================

export const completeVerification = async ({
    userId,
    challengeId,
    claimToken
}) => {

    const result = await redisClient.eval(
        DELETE_VERIFICATION_SCRIPT,
        1,

        getOtpKey(userId),

        challengeId,
        claimToken
    );

    return Number(result) === 1;
};
