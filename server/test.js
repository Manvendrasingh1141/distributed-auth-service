import {
    enqueueVerificationEmail,
    closeEmailQueue
} from "./src/queues/email.queue.js";

try {
    const result = await enqueueVerificationEmail({
        userId: "U501",
        challengeId: "V101",
        deliveryId: "D101"
    });

    console.log("Email job queued:", result);

} catch (error) {
    console.error("Queue test failed:", error);

} finally {
    await closeEmailQueue();
}