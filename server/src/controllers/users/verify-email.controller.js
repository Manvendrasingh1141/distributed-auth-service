
import pool from "../../configs/postgres.js";

import {
    verifyOtpChallenge,
    releaseVerification,
    completeVerification
} from "../../services/otp.service.js";

// ==========================================
// VERIFY EMAIL CONTROLLER
// ==========================================

export const verifyEmailController = async (req, res) => {

    const { email, otp } = req.body ?? {};

    // ======================================
    // STEP 1: VALIDATE INPUT
    // ======================================

    if (
        typeof email !== "string" ||
        typeof otp !== "string" ||
        !/^\d{6}$/.test(otp)
    ) {
        return res.status(400).json({
            message: "Valid email and six-digit OTP are required"
        });
    }

    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail || normalizedEmail.length > 254) {
        return res.status(400).json({
            message: "Invalid email"
        });
    }

    const client = await pool.connect();

    let transactionOpen = false;
    let verificationClaim = null;
    let userId = null;

    try {

        // ======================================
        // STEP 2: BEGIN POSTGRESQL TRANSACTION
        // ======================================

        await client.query("BEGIN");
        transactionOpen = true;


        // ======================================
        // STEP 3: FIND AND LOCK USER
        // ======================================

        const userResult = await client.query(
            `SELECT
                id,
                email,
                account_status,
                email_verified_at

             FROM users.users

             WHERE LOWER(email) = $1

             FOR UPDATE`,
            [normalizedEmail]
        );

        if (!userResult.rows.length) {
            await client.query("ROLLBACK");
            transactionOpen = false;

            return res.status(400).json({
                message: "Invalid or expired verification code"
            });
        }

        if (userResult.rows.length > 1) {
            await client.query("ROLLBACK");
            transactionOpen = false;

            console.error(
                `Duplicate user rows detected during verification for ${normalizedEmail}`
            );

            return res.status(500).json({
                message: "Account state conflict. Please contact support."
            });
        }

        const user = userResult.rows[0];

        userId = user.id;


        // ======================================
        // STEP 4: CHECK ACCOUNT STATUS
        // ======================================

        if (user.account_status === "active") {

            await client.query("COMMIT");
            transactionOpen = false;

            return res.status(200).json({
                message: "Email is already verified"
            });
        }

        if (user.account_status !== "pending_verification") {

            await client.query("ROLLBACK");
            transactionOpen = false;

            return res.status(403).json({
                message: "Account cannot be verified"
            });
        }


        // ======================================
        // STEP 5: VALIDATE AND CLAIM OTP IN REDIS
        // ======================================

        const verificationResult = await verifyOtpChallenge({
            userId: user.id,
            submittedOtp: otp
        });

        if (!verificationResult.success) {

            await client.query("ROLLBACK");
            transactionOpen = false;

            const { reason, attemptsRemaining } = verificationResult;

            if (
                reason === "MISSING" ||
                reason === "EXPIRED" ||
                reason === "STALE_CHALLENGE"
            ) {
                return res.status(400).json({
                    message: "OTP is invalid or has expired"
                });
            }

            if (
                reason === "LOCKED" ||
                reason === "MAX_ATTEMPTS"
            ) {
                return res.status(429).json({
                    message: "Maximum verification attempts reached. Request a new OTP."
                });
            }

            if (reason === "INVALID") {
                return res.status(400).json({
                    message: "Incorrect OTP",
                    attemptsRemaining
                });
            }

            if (reason === "BUSY") {
                return res.status(409).json({
                    message: "Another verification request is being processed. Please retry."
                });
            }

            return res.status(400).json({
                message: "OTP cannot be verified"
            });
        }

        // Save the claim information.
        verificationClaim = {
            challengeId: verificationResult.challengeId,
            claimToken: verificationResult.claimToken
        };


        // ======================================
        // STEP 6: ACTIVATE USER IN POSTGRESQL
        // ======================================

        const activationResult = await client.query(
            `UPDATE users.users

             SET
                account_status = 'active',
                email_verified_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP

             WHERE id = $1
               AND account_status = 'pending_verification'

             RETURNING id, email_verified_at`,
            [user.id]
        );

        if (activationResult.rows.length !== 1) {
            throw new Error("Account activation failed");
        }


        // ======================================
        // STEP 7: COMMIT POSTGRESQL
        // ======================================

        await client.query("COMMIT");
        transactionOpen = false;


        // ======================================
        // STEP 8: DELETE OTP CHALLENGE FROM REDIS
        // ======================================

        try {

            const deleted = await completeVerification({
                userId: user.id,
                challengeId: verificationClaim.challengeId,
                claimToken: verificationClaim.claimToken
            });

            if (!deleted) {
                console.warn(
                    "Account activated, but OTP cleanup needs reconciliation"
                );
            }

        } catch (redisError) {

            // Account activation is already committed.
            // Never report this as an account activation failure.

            console.error(
                "OTP cleanup failed:",
                redisError.message
            );
        }


        // ======================================
        // STEP 9: SUCCESS RESPONSE
        // ======================================

        return res.status(200).json({
            message: "Email verified successfully. You can now log in.",

            account: {
                id: user.id,
                email: user.email,
                account_status: "active",
                email_verified_at:
                    activationResult.rows[0].email_verified_at
            }
        });

    } catch (error) {

        // ======================================
        // STEP 10: HANDLE FAILURE
        // ======================================

        if (transactionOpen) {
            await client.query("ROLLBACK").catch(() => {});
            transactionOpen = false;
        }

        console.error("Email verification error:", error);

        // Release the Redis verification claim when
        // PostgreSQL activation did not succeed.
        if (verificationClaim && userId) {

            try {

                await releaseVerification({
                    userId,
                    challengeId: verificationClaim.challengeId,
                    claimToken: verificationClaim.claimToken
                });

            } catch (releaseError) {

                console.error(
                    "Verification claim release failed:",
                    releaseError.message
                );
            }
        }

        return res.status(503).json({
            message: "Verification service temporarily unavailable"
        });

    } finally {

        client.release();
    }
};
