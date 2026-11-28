
import crypto from "node:crypto";
import config from "../configs/env.js";

// ==========================================
// 1. OTP GENERATION
// ==========================================

export const generateOtp = () => {
    return crypto
        .randomInt(0, 1_000_000)
        .toString()
        .padStart(6, "0");
};

// ==========================================
// 2. SECRET VALIDATION
// ==========================================

const getOtpPepper = () => {
    const pepper = config.OTP_PEPPER;

    if (typeof pepper !== "string" || pepper.length < 32) {
        throw new Error("OTP_PEPPER must be at least 32 characters");
    }

    return pepper;
};

const getEncryptionKey = () => {
    const key = Buffer.from(
        config.OTP_ENCRYPTION_KEY,
        "base64"
    );

    // AES-256 requires exactly 32 bytes.
    if (key.length !== 32) {
        throw new Error(
            "OTP_ENCRYPTION_KEY must be a base64-encoded 32-byte key"
        );
    }

    return key;
};

// ==========================================
// 3. HASH OTP USING HMAC-SHA256
// ==========================================

export const hashOtp = (userId, otp) => {
    if (
        !userId ||
        typeof otp !== "string" ||
        !/^\d{6}$/.test(otp)
    ) {
        throw new Error("Invalid OTP input");
    }

    return crypto
        .createHmac("sha256", getOtpPepper())
        .update(`email-verification:v1:${userId}:${otp}`)
        .digest("hex");
};

// ==========================================
// 4. VERIFY SUBMITTED OTP
// ==========================================

export const verifyOtp = (userId, submittedOtp, storedHash) => {
    if (
        !userId ||
        typeof submittedOtp !== "string" ||
        !/^\d{6}$/.test(submittedOtp) ||
        typeof storedHash !== "string" ||
        !/^[a-f0-9]{64}$/i.test(storedHash)
    ) {
        return false;
    }

    const submittedHash = hashOtp(userId, submittedOtp);

    const storedBuffer = Buffer.from(storedHash, "hex");
    const submittedBuffer = Buffer.from(submittedHash, "hex");

    return crypto.timingSafeEqual(
        storedBuffer,
        submittedBuffer
    );
};

// ==========================================
// 5. ENCRYPT OTP FOR EMAIL WORKER
// ==========================================

export const encryptOtp = (otp) => {
    if (
        typeof otp !== "string" ||
        !/^\d{6}$/.test(otp)
    ) {
        throw new Error("Invalid OTP");
    }

    const key = getEncryptionKey();

    // GCM recommends a unique 12-byte IV.
    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv(
        "aes-256-gcm",
        key,
        iv
    );

    const ciphertext = Buffer.concat([
        cipher.update(otp, "utf8"),
        cipher.final()
    ]);

    const authTag = cipher.getAuthTag();

    return {
        ciphertext: ciphertext.toString("base64"),
        iv: iv.toString("base64"),
        authTag: authTag.toString("base64")
    };
};

// ==========================================
// 6. DECRYPT OTP INSIDE EMAIL WORKER
// ==========================================

export const decryptOtp = ({
    ciphertext,
    iv,
    authTag
}) => {
    if (!ciphertext || !iv || !authTag) {
        throw new Error("Encrypted OTP data is incomplete");
    }

    const key = getEncryptionKey();

    const ivBuffer = Buffer.from(iv, "base64");
    const authTagBuffer = Buffer.from(authTag, "base64");

    if (ivBuffer.length !== 12 || authTagBuffer.length !== 16) {
        throw new Error("Invalid encrypted OTP parameters");
    }

    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        key,
        ivBuffer
    );

    decipher.setAuthTag(authTagBuffer);

    const decrypted = Buffer.concat([
        decipher.update(
            Buffer.from(ciphertext, "base64")
        ),
        decipher.final()
    ]);

    return decrypted.toString("utf8");
};
