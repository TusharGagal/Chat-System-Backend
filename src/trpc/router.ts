import { authRouter } from "../routes/auth.router";
import { roomRouter } from "../routes/room.router";
import { uploadRouter } from "../routes/upload.router";
import { router } from "./trpc";


export const appRouter = router({
    auth: authRouter,
    room: roomRouter,
    upload: uploadRouter
})

export type AppRouter = typeof appRouter;