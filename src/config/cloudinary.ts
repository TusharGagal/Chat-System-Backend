import "dotenv/config"
import { v2 as cloudinary } from "cloudinary"

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
});

export { cloudinary };
// Allowed file types and their Cloudinary resource types
// Cloudinary needs to know this to handle the upload correctly

export const ALLOWED_MIME_TYPES: Record<string, "image" | "video" | "raw"> = {
    // Images
    "image/jpeg": "image",
    "image/png": "image",
    "image/gif": "image",
    "image/webp": "image",
    // Audio — Cloudinary uses "video" resource type for audio too
    "audio/mpeg": "video",
    "audio/wav": "video",
    "audio/ogg": "video",
    // Documents
    "application/pdf": "raw",
    "application/msword": "raw",
};

// Maximum file size — 10MB
export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;