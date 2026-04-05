import z from "zod";
import { protectedProcedure, router } from "../trpc/trpc";
import { ALLOWED_MIME_TYPES, cloudinary, MAX_FILE_SIZE_BYTES } from "../config/cloudinary";
import { TRPCError } from "@trpc/server";


export const uploadRouter = router({
    getUploadSignature: protectedProcedure.input(z.object({
        mimeType: z.string(),
        fileName: z.string(),
        fileSizeInBytes: z.number(),
    })).mutation(async ({ ctx, input }) => {
        const resourceType = ALLOWED_MIME_TYPES[input.mimeType];
        if (!resourceType) {
            throw new TRPCError({
                code: "BAD_REQUEST",
                message: `File type ${input.mimeType} is not supported.`
            })
        }

        if (input.fileSizeInBytes > MAX_FILE_SIZE_BYTES) {
            throw new TRPCError({
                code: "BAD_REQUEST",
                message: "File size exceeds the 10MB limit."
            })
        }

        const timestamp = Math.round(new Date().getTime() / 1000);
        const folder = `chat-uploads/${ctx.user.userId}`

        const signature = cloudinary.utils.api_sign_request(
            { timestamp, folder },
            process.env.CLOUDINARY_API_SECRET as string
        );

        return {
            signature,
            timestamp,
            folder,
            resourceType,
            cloudName: process.env.CLOUDINARY_CLOUD_NAME,
            apiKey: process.env.CLOUDINARY_API_KEY,
            uploadUrl: `https://api.cloudinary.com/v1_1/${process.env.CLOUDINARY_CLOUD_NAME}/${resourceType}/upload`
        }
    })
})