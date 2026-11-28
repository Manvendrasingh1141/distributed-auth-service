
import bcrypt from "bcrypt";
import pool from "../../configs/postgres.js";
import {
    createOtp
} from "../../services/otp.service.js";

import {
    enqueueVerificationEmail
} from "../../queues/email.queue.js";

// ==========================================
// REGISTER USER
// ==========================================

const registerUser = async (req, res) => {

    try {

        // ======================================
        // STEP 1: EXTRACT REQUEST DATA
        // ======================================

        const {
            full_name,
            email,
            password
        } = req.body ?? {};


        // ======================================
        // STEP 2: VALIDATE INPUT
        // ======================================

        if (
            typeof full_name !== "string" ||
            typeof email !== "string" ||
            typeof password !== "string"
        ) {
            return res.status(400).json({
                message: "All fields are required"
            });
        }

        const normalizedName = full_name.trim();

        const normalizedEmail = email
            .trim()
            .toLowerCase();

        if (
            !normalizedName ||
            !normalizedEmail ||
            !password
        ) {
            return res.status(400).json({
                message: "All fields are required"
            });
        }

        if (
            normalizedName.length > 120 ||
            normalizedEmail.length > 254
        ) {
            return res.status(400).json({
                message: "Input exceeds allowed length"
            });
        }

        // bcrypt processes at most 72 UTF-8 bytes.
        if (Buffer.byteLength(password, "utf8") > 72) {
            return res.status(400).json({
                message: "Password is too long"
            });
        }


        // ======================================
        // STEP 3: PRE-CHECK DUPLICATE EMAIL
        // ======================================

        const existingUser = await pool.query(
            `SELECT id
             FROM users.users
             WHERE LOWER(email) = $1
             LIMIT 1`,
            [normalizedEmail]
        );

        if (existingUser.rows.length > 0) {
            return res.status(409).json({
                message: "An account with this email already exists."
            });
        }


        // ======================================
        // STEP 4: HASH PASSWORD
        // ======================================

        const passwordHash = await bcrypt.hash(
            password,
            12
        );


        // ======================================
        // STEP 5: CREATE USER IN POSTGRESQL
        // ======================================

        const userResult = await pool.query(
            `INSERT INTO users.users (
                full_name,
                email,
                password_hash
            )
            VALUES ($1, $2, $3)

            RETURNING
                id,
                full_name,
                email,
                account_status,
                created_at`,
            [
                normalizedName,
                normalizedEmail,
                passwordHash
            ]
        );

        const user = userResult.rows[0];


        // ======================================
        // STEP 5: CREATE OTP CHALLENGE IN REDIS
        // ======================================

        let otpResult;

        try {

            otpResult = await createOtp(user.id);

        } catch (redisError) {

            console.error(
                "OTP creation failed:",
                redisError.message
            );

            // User creation has already committed.
            // Do not pretend it was rolled back.

            return res.status(202).json({
                message:
                    "Your account has been created. Email verification could not be initiated right now. Please try requesting a verification code again.",
                accountStatus: user.account_status
            });
        }


        // ======================================
        // STEP 6: HANDLE EXISTING CHALLENGE
        // ======================================

        if (!otpResult.created) {

            return res.status(202).json({
                message:
                    "Your account is awaiting email verification. Please check your email or request another code.",
                accountStatus: user.account_status
            });
        }


        // ======================================
        // STEP 7: ENQUEUE EMAIL JOB
        // ======================================

        try {

            await enqueueVerificationEmail({
                userId: user.id,
                challengeId: otpResult.challengeId,
                deliveryId: otpResult.deliveryId
            });

        } catch (queueError) {

            console.error(
                "Verification email enqueue failed:",
                queueError.message
            );

            // Redis OTP challenge still exists.
            // A delivery reconciler or resend operation
            // must enqueue the delivery again.

            return res.status(202).json({
                message:
                    "Your account has been created. Verification email scheduling is pending. Please try requesting the verification email again.",
                accountStatus: user.account_status
            });
        }


        // ======================================
        // STEP 8: SEND REGISTRATION RESPONSE
        // ======================================

        return res.status(201).json({
            message:
                "Registration successful. Please check your email for the verification code.",

            user: {
                id: user.id,
                full_name: user.full_name,
                email: user.email
            },

            accountStatus: user.account_status

        });

    } catch (error) {

        // ======================================
        // STEP 9: HANDLE DUPLICATE EMAIL
        // ======================================

        if (
            error.code === "23505" &&
            error.constraint === "users_email_unique_idx"
        ) {
            return res.status(409).json({
                message:
                    "An account with this email already exists."
            });
        }


        console.error("Registration error:", error);

        return res.status(500).json({
            message: "Server error"
        });
    }
};

const registerController = {
    registerUser
};

export default registerController;