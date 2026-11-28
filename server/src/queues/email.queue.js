
import { Queue } from "bullmq";

import {
    createBullMQProducerConnection
} from "../configs/redis.js";

// ==========================================
// QUEUE CONFIGURATION
// ==========================================

const QUEUE_NAME = "email-verification";

const producerConnection =
    createBullMQProducerConnection();

// ==========================================
// CREATE BULLMQ QUEUE
// ==========================================

export const emailQueue = new Queue(
    QUEUE_NAME,
    {
        connection: producerConnection,

        defaultJobOptions: {
            // Retry failed email deliveries.
            attempts: 5,

            // Exponential backoff:
            // 1s -> 2s -> 4s -> 8s ...
            backoff: {
                type: "exponential",
                delay: 1000
            },

            // Retain completed jobs temporarily for
            // debugging and operational visibility.
            removeOnComplete: {
                age: 24 * 60 * 60,
                count: 10000
            },

            // Retain failed jobs for investigation.
            removeOnFail: {
                age: 7 * 24 * 60 * 60,
                count: 5000
            }
        }
    }
);

// ==========================================
// ADD VERIFICATION EMAIL JOB
// ==========================================

export const enqueueVerificationEmail = async ({
    userId,
    challengeId,
    deliveryId
}) => {

    if (!userId || !challengeId || !deliveryId) {
        throw new Error(
            "userId, challengeId and deliveryId are required"
        );
    }

    const job = await emailQueue.add(
        "send-verification-email",

        {
            userId,
            challengeId,
            deliveryId
        },

        {
            // The same logical delivery must not
            // create multiple active queue jobs.
            deduplication: {
                id: `otp-email-${deliveryId}`
            }
        }
    );

    return {
        jobId: job.id,
        deliveryId
    };
};

// ==========================================
// QUEUE MONITORING
// ==========================================

emailQueue.on("error", (error) => {
    console.error("Email queue error:", error);
});

// ==========================================
// GRACEFUL SHUTDOWN
// ==========================================

export const closeEmailQueue = async () => {
    await emailQueue.close();

    if (producerConnection.status !== "end") {
        await producerConnection.quit();
    }
};
