
import nodemailer from "nodemailer";
import config from "../configs/env.js";

// ==========================================
// 1. CREATE SMTP TRANSPORTER
// ==========================================

const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,

    port: Number(config.SMTP_PORT),

    // Port 465 uses implicit TLS.
    // Port 587 normally starts with STARTTLS.
    secure: Number(config.SMTP_PORT) === 465,

    auth: {
        user: config.SMTP_USER,
        pass: config.SMTP_PASSWORD
    },

    // Connection pooling improves efficiency
    // when sending multiple emails.
    pool: true,
    maxConnections: 5,
    maxMessages: 100,

    tls: {
        minVersion: "TLSv1.2"
    }
});

// ==========================================
// 2. ESCAPE HTML INPUT
// ==========================================

const escapeHtml = (value = "") => {
    return String(value).replace(/[&<>"']/g, (char) => {
        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };

        return entities[char];
    });
};

// ==========================================
// 3. SEND VERIFICATION EMAIL
// ==========================================

const sendVerificationEmail = async ({
    to,
    fullName,
    otp
}) => {

    if (!to || !otp || !/^\d{6}$/.test(otp)) {
        throw new Error("Invalid verification email details");
    }

    const safeName = escapeHtml(fullName || "User");

    const mailOptions = {
        from: config.MAIL_FROM,

        to,

        subject: "Verify your email address",

        // Plain-text fallback
        text: `
Hello ${fullName || "User"},

Thank you for registering.

Your email verification code is: ${otp}

This code expires 10 minutes after it was generated.

Do not share this code with anyone.

If you did not request this verification, you can ignore this email.
        `.trim(),

        // HTML email
        html: `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="UTF-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <title>Email Verification</title>
        </head>

        <body style="
            margin: 0;
            padding: 30px 15px;
            background-color: #f4f6f8;
            font-family: Arial, sans-serif;
        ">

            <div style="
                max-width: 480px;
                margin: auto;
                background: #ffffff;
                padding: 30px;
                border-radius: 10px;
            ">

                <h2 style="color: #222;">
                    Verify your email
                </h2>

                <p style="color: #555;">
                    Hello ${safeName},
                </p>

                <p style="color: #555;">
                    Thank you for registering.
                    Please use the following code to activate your account.
                </p>

                <div style="
                    margin: 25px 0;
                    padding: 18px;
                    background: #f1f5f9;
                    text-align: center;
                    border-radius: 8px;
                ">

                    <span style="
                        font-size: 32px;
                        font-weight: bold;
                        letter-spacing: 8px;
                        color: #2563eb;
                    ">
                        ${otp}
                    </span>

                </div>

                <p style="color: #555;">
                    This code expires 10 minutes after it was generated.
                </p>

                <p style="color: #d97706;">
                    Never share this verification code with anyone.
                </p>

                <hr style="
                    border: none;
                    border-top: 1px solid #eee;
                    margin: 25px 0;
                " />

                <p style="
                    color: #888;
                    font-size: 12px;
                ">
                    If you did not request this verification,
                    you can safely ignore this email.
                </p>

            </div>

        </body>
        </html>
        `
    };

    // Send email.
    const info = await transporter.sendMail(mailOptions);

    // Treat rejected recipients as a delivery failure.
    if (info.rejected && info.rejected.length > 0) {
        throw new Error("Email recipient was rejected by the SMTP server");
    }

    return {
        messageId: info.messageId,
        accepted: info.accepted
    };
};

// ==========================================
// 4. VERIFY SMTP CONNECTION
// ==========================================

const verifyMailerConnection = async () => {
    await transporter.verify();

    console.log("SMTP connection is ready");
};

// ==========================================
// 5. EXPORT MAILER SERVICE
// ==========================================

export default {
    sendVerificationEmail,
    verifyMailerConnection
};
