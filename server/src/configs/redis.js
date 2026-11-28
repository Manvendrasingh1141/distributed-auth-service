
import IORedis from "ioredis";
import config from "./env.js";

// ==========================================
// COMMON REDIS CONNECTION OPTIONS
// ==========================================

const commonOptions = {
    connectTimeout: 10000,

    enableReadyCheck: true,

    retryStrategy(times) {
        // Retry with capped delay.
        return Math.min(times * 200, 2000);
    }
};

// ==========================================
// 1. APPLICATION REDIS CONNECTION
// ==========================================

// Used by:
// - OTP storage
// - OTP Lua scripts
// - Session cache
// - Rate limiting

export const redisClient = new IORedis(
    config.REDIS_URL,
    {
        ...commonOptions,

        // Don't let an API request wait indefinitely
        // when Redis is unavailable.
        maxRetriesPerRequest: 1
    }
);

// ==========================================
// 2. BULLMQ PRODUCER CONNECTION
// ==========================================

// Used by API instances to enqueue email jobs.

export const createBullMQProducerConnection = () => {
    return new IORedis(
        config.REDIS_URL,
        {
            ...commonOptions,
            maxRetriesPerRequest: 1
        }
    );
};

// ==========================================
// 3. BULLMQ WORKER CONNECTION
// ==========================================

// Used by background workers to consume jobs.
// BullMQ workers require maxRetriesPerRequest: null.

export const createBullMQWorkerConnection = () => {
    return new IORedis(
        config.REDIS_URL,
        {
            ...commonOptions,
            maxRetriesPerRequest: null
        }
    );
};

// ==========================================
// REDIS CONNECTION MONITORING
// ==========================================

redisClient.on("connect", () => {
    console.log("Redis connecting...");
});

redisClient.on("ready", () => {
    console.log("Redis connection ready");
});

redisClient.on("error", (error) => {
    console.error("Redis connection error:", error.message);
});

redisClient.on("close", () => {
    console.warn("Redis connection closed");
});

// ==========================================
// GRACEFUL SHUTDOWN
// ==========================================

export const closeRedisConnection = async () => {
    if (redisClient.status !== "end") {
        await redisClient.quit();
    }
};


const redisConfig = {
    redisClient,
    createBullMQProducerConnection,
    createBullMQWorkerConnection,
    closeRedisConnection
};

export default redisClient;