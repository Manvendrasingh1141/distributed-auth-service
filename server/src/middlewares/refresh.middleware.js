import crypto from "crypto";


export const refreshMiddleware = (req, res, next) => {
    try {
        // 1. Extract refresh token from HttpOnly cookie
        const refreshToken = req.cookies?.refreshToken;

        if (!refreshToken) {
            return res.status(401).json({
                message: "Refresh token missing"
            });
        }

        // 2. Generate SHA-256 hash
        const refreshTokenHash = crypto
            .createHash("sha256")
            .update(refreshToken)
            .digest("hex");

        // 3. Attach hash to request
        req.refreshTokenHash = refreshTokenHash;

        // 4. Pass control to the next middleware/controller
        return next();

    } catch (error) {
        console.error("Refresh middleware error:", error);

        return res.status(500).json({
            message: "Internal server error"
        });
    }
};
