import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
    PORT: z.string().default("4000"),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    DATABASE_URL: z.string(),
    REDIS_URL: z.string(),
    JWT_SECRET: z.string().min(32),
    JWT_EXPIRES_IN: z.string().default("7d"),
    CLOUDINARY_CLOUD_NAME: z.string(),
    CLOUDINARY_API_KEY: z.string(),
    CLOUDINARY_API_SECRET: z.string(),
    CLIENT_URL: z.string().default("http://localhost:3000"),
})

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
    console.error("Missing enviornment variables:", z.treeifyError(parsed.error));
    process.exit(1);
}

export const env = parsed.data;