import config from '../configs/env.js';
import jwt from 'jsonwebtoken';
import pool from '../configs/postgres.js';
import redisClient from "../configs/redis.js";

const AUTH_CACHE_TTL = 30;

export const authMiddleware = async (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !/^Bearer\s+\S+$/i.test(authHeader)) {
        return res.status(401).json({ message: "Unauthorized" });
    }

    const accessToken = authHeader.split(/\s+/)[1];

    // 1. Verify JWT locally
    let decoded;

    try {
        decoded = jwt.verify(accessToken, config.JWT_SECRET);

        if (!decoded.user_id || !decoded.session_id) {
            return res.status(401).json({
                message: "Invalid access token"
            });
        }
    } catch {
        return res.status(401).json({
            message: "Invalid or expired access token"
        });
    }

    const sessionKey = `auth:session:${decoded.session_id}`;
    const userKey = `auth:user:${decoded.user_id}`;

    let session;
    let user;
    let cacheHit = false;

    // 2. Try Redis first
    try {
        const results = await redisClient
            .pipeline()
            .get(sessionKey)
            .get(userKey)
            .exec();

        if (
            results &&
            !results[0][0] &&
            !results[1][0] &&
            results[0][1] &&
            results[1][1]
        ) {
            session = JSON.parse(results[0][1]);
            user = JSON.parse(results[1][1]);

            cacheHit = true;
        }
    } catch (redisError) {
        // Redis unavailable: fall back to PostgreSQL
        console.error("Redis read failed:", redisError);
    }

    // 3. Cache miss: read authoritative state from PostgreSQL
    if (!cacheHit) {
        try {
            const result = await pool.query(
                `SELECT
                    s.id,
                    s.user_id,
                    s.status AS session_status,
                    s.idle_expires_at,
                    s.absolute_expires_at,
                    u.account_status
                 FROM auth.sessions s
                 JOIN users.users u ON u.id = s.user_id
                 WHERE s.id = $1
                   AND s.user_id = $2`,
                [decoded.session_id, decoded.user_id]
            );

            if (!result.rows.length) {
                return res.status(401).json({
                    message: "Session not found"
                });
            }

            const row = result.rows[0];

            session = {
                id: row.id,
                user_id: row.user_id,
                status: row.session_status,
                idle_expires_at: row.idle_expires_at,
                absolute_expires_at: row.absolute_expires_at
            };

            user = {
                account_status: row.account_status
            };

            // 4. Populate Redis cache
            const now = Date.now();

            const idleRemaining = Math.floor(
                (new Date(session.idle_expires_at).getTime() - now) / 1000
            );

            const absoluteRemaining = Math.floor(
                (new Date(session.absolute_expires_at).getTime() - now) / 1000
            );

            const sessionTTL = Math.min(
                AUTH_CACHE_TTL,
                idleRemaining,
                absoluteRemaining
            );

            if (sessionTTL > 0) {
                try {
                    await redisClient
                        .pipeline()
                        .set(sessionKey, JSON.stringify(session), "EX", sessionTTL)
                        .set(userKey, JSON.stringify(user), "EX", AUTH_CACHE_TTL)
                        .exec();
                } catch (cacheError) {
                    console.error("Redis cache write failed:", cacheError);
                }
            }

        } catch (dbError) {
            console.error("Session validation failed:", dbError);

            return res.status(503).json({
                message: "Authentication service temporarily unavailable"
            });
        }
    }

    // 5. Validate cached or freshly loaded state
    const now = Date.now();

    const sessionIsValid =
        session.user_id === decoded.user_id &&
        session.status === "active" &&
        new Date(session.idle_expires_at).getTime() > now &&
        new Date(session.absolute_expires_at).getTime() > now;

    if (!sessionIsValid) {
        return res.status(401).json({
            message: "Session expired or revoked"
        });
    }

    if (user.account_status !== "active") {
        return res.status(403).json({
            message: "Account is not active"
        });
    }

    // 6. Attach authenticated identity
    req.user = {
        user_id: decoded.user_id,
        session_id: decoded.session_id,
        email: decoded.email
    };

    return next();
};
