import "dotenv/config"
import Redis from "ioredis"

export const redis = new Redis(process.env.REDIS_URL as string, {
    maxRetriesPerRequest: 3,
    tls: {
        rejectUnauthorized: false,
    },
    retryStrategy(times) {
        if (times > 3) {
            return null; // stop retrying after 3 attempts
        }
        return Math.min(times * 200, 1000);
    },

});

redis.on("connect", () => console.log("Redis Connected"));
redis.on("error", (err) => console.error("Redis error:", err));

// Typing indicator helpers
// key pattern : typing:{roomId}:{userId}
// TTL: 5 seconds - auto clears if user disconnects

const typing_ttl = 5;

export const typingKeys = {
    // called when user starts typing
    setTyping: async (roomId: string, userId: string, username: string) => {
        const key = `typing:${roomId}:${userId}`;
        await redis.setex(key, typing_ttl, username);
    },
    // called when user stops typing
    clearTyping: async (roomId: string, userId: string) => {
        const key = `typing:${roomId}:${userId}`;
        await redis.del(key);
    },
    // get all users currently typing in a room
    getTypingUsers: async (roomId: string): Promise<string[]> => {
        const keys = await redis.keys(`typing:${roomId}:*`);
        if (keys.length === 0) return [];
        const usernames = await redis.mget(...keys);
        return usernames.filter((u): u is string => u !== null);
    }
}
