
import pool from "../../configs/postgres.js";

import {
    createOtp,
    resendOtp
} from "../../services/otp.service.js";

import {
    enqueueVerificationEmail
} from "../../queues/email.queue.js";

 const resendOtpController = async (req, res) => {
    try {
        // 1. Extract email
        const { email } = req.body ?? {};

        if (
            typeof email !== "string" ||
            !email.trim()
        ) {
            return res.status(400).json({
                message: "Email is required"
            });
        }

        const normalizedEmail = email.trim().toLowerCase();

        // 2. Find user in PostgreSQL
        const result = await pool.query(
            `SELECT id, email, account_status
             FROM users.users
             WHERE LOWER(email) = $1`,
            [normalizedEmail]
        );

        // Generic response prevents email enumeration.
        const genericResponse = () => {
            return res.status(202).json({
                message:
                    "If your account requires verification, an email will be sent when eligible."
            });
        };

        if (!result.rows.length) {
            return genericResponse();
        }

        if (result.rows.length > 1) {
            console.error(
                `Duplicate user rows detected during resend-otp for ${normalizedEmail}`
            );

            return res.status(500).json({
                message: "Account state conflict. Please contact support."
            });
        }

        const user = result.rows[0];

        // 3. Only pending accounts need verification.
        if (user.account_status !== "pending_verification") {
            return genericResponse();
        }

        // 4. Ask Redis to authorize a resend.
        let delivery = await resendOtp(user.id);

        // 5. If the previous challenge expired or is missing,
        // create a new challenge.
        if (
            !delivery.allowed &&
            ["NO_CHALLENGE", "EXPIRED"].includes(delivery.reason)
        ) {
            const newChallenge = await createOtp(user.id);

            if (!newChallenge.created) {
                return genericResponse();
            }

            delivery = {
                allowed: true,
                challengeId: newChallenge.challengeId,
                deliveryId: newChallenge.deliveryId
            };
        }

        // 6. Cooldown or delivery limit reached.
        if (!delivery.allowed) {
            return genericResponse();
        }

        // 7. Enqueue email through BullMQ.
        await enqueueVerificationEmail({
            userId: user.id,
            challengeId: delivery.challengeId,
            deliveryId: delivery.deliveryId
        });

        // 8. Return generic response.
        return genericResponse();

    } catch (error) {
        console.error("Resend OTP error:", error);

        return res.status(503).json({
            message: "Verification service temporarily unavailable"
        });
    }
};


export default resendOtpController;