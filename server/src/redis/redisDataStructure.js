
import { createClient } from "redis";

const redis = createClient({
    url: process.env.REDIS_URL || "redis://localhost:6379"
});

redis.on("error", (error) => {
    console.error("Redis error:", error);
});

async function practiceRedis() {
    try {
        await redis.connect();

        console.log("Connected to Redis!");

        const prefix = "flashcart:practice";

        // ==================================
        // 1. STRINGS
        // ==================================

        console.log("\n--- STRINGS ---");

        // Store product inventory
        await redis.set(`${prefix}:stock:101`, "100");

        // Retrieve inventory
        const stock = await redis.get(`${prefix}:stock:101`);
        console.log("Initial stock:", stock);

        // Atomic increment
        await redis.incr(`${prefix}:stock:101`);

        // Atomic decrement
        await redis.decr(`${prefix}:stock:101`);

        // Set a value with expiration of 60 seconds
        await redis.set(
            `${prefix}:sale:status`,
            "ACTIVE",
            { EX: 60 }
        );

        console.log(
            "Sale status:",
            await redis.get(`${prefix}:sale:status`)
        );


        // ==================================
        // 2. HASHES
        // ==================================

        console.log("\n--- HASHES ---");

        const productKey = `${prefix}:product:101`;

        // Store product details
        await redis.hSet(productKey, {
            name: "iPhone 17",
            category: "Electronics",
            price: "79999",
            stock: "100"
        });

        // Retrieve all product details
        const product = await redis.hGetAll(productKey);

        console.log("Product:", product);

        // Retrieve a particular field
        const price = await redis.hGet(productKey, "price");

        console.log("Product price:", price);

        // Increment product views
        await redis.hIncrBy(productKey, "views", 1);

        console.log(
            "Product views:",
            await redis.hGet(productKey, "views")
        );


        // ==================================
        // 3. LISTS
        // ==================================

        console.log("\n--- LISTS ---");

        const recentViewsKey = `${prefix}:user:42:recent-views`;

        // Add recently viewed products
        await redis.lPush(recentViewsKey, "product:101");
        await redis.lPush(recentViewsKey, "product:102");
        await redis.lPush(recentViewsKey, "product:103");

        // Retrieve recent views
        const recentViews = await redis.lRange(
            recentViewsKey,
            0,
            -1
        );

        console.log("Recent views:", recentViews);

        // Keep only the latest 5 entries
        await redis.lTrim(recentViewsKey, 0, 4);


        // ==================================
        // 4. SETS
        // ==================================

        console.log("\n--- SETS ---");

        const wishlistKey = `${prefix}:user:42:wishlist`;

        // Add products to wishlist
        await redis.sAdd(wishlistKey, [
            "product:101",
            "product:102",
            "product:103",
            "product:101"
        ]);

        // Retrieve all wishlist products
        const wishlist = await redis.sMembers(wishlistKey);

        console.log("Wishlist:", wishlist);

        // Check whether product exists
        const exists = await redis.sIsMember(
            wishlistKey,
            "product:101"
        );

        console.log("Product 101 in wishlist:", exists);

        // Remove a product
        await redis.sRem(wishlistKey, "product:102");


        // ==================================
        // 5. SORTED SETS
        // ==================================

        console.log("\n--- SORTED SETS ---");

        const trendingKey = `${prefix}:products:trending`;

        // Store products with popularity scores
        await redis.zAdd(trendingKey, [
            { score: 150, value: "product:101" },
            { score: 300, value: "product:102" },
            { score: 200, value: "product:103" }
        ]);

        // Retrieve products by descending score
        const trendingProducts = await redis.zRangeWithScores(
            trendingKey,
            0,
            -1,
            { REV: true }
        );

        console.log("Trending products:", trendingProducts);

        // Increment popularity score
        await redis.zIncrBy(
            trendingKey,
            50,
            "product:101"
        );

        console.log(
            "Updated top product:",
            await redis.zRangeWithScores(
                trendingKey,
                0,
                0,
                { REV: true }
            )
        );

    } catch (error) {
        console.error("Something went wrong:", error);
    } finally {
        if (redis.isOpen) {
            await redis.quit();
        }
    }
}

practiceRedis();

async function addRecentView(userId, productId) {
    const key = `flashcart:user:${userId}:recent-views`;

    // Execute all operations atomically
    await redis.multi()
        .lRem(key, 0, productId)   // Remove previous occurrence
        .lPush(key, productId)     // Add at the beginning
        .lTrim(key, 0, 9)          // Keep only latest 10
        .exec();

    return await redis.lRange(key, 0, -1);
}