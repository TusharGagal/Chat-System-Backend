import "dotenv/config";
import express from "express";
import { createServer } from "http";
import cors from "cors";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "./trpc/router";
import { createContext } from "./trpc/trpc";
import { initSocketServer } from "./socket/socket.server"
import prisma from "./config/prisma";
import { redis } from "./config/redis";
import { env } from "./config/env";
import { timeStamp } from "console";

async function main() {
    // create express app
    const app = express();
    app.use(cors());
    app.use(express.json());

    // health check endpoint
    app.get("/health", (_, res) => {
        res.json({ status: "ok", timeStamp: new Date().toISOString() })
    })

    // mount trpc
    app.use("/trpc", createExpressMiddleware({
        router: appRouter,
        createContext,
        onError: ({ error, path }) => {
            console.error(`tRPC error on ${path}:`, error);
        },
    }));

    // create HTTP server
    const httpServer = createServer(app);

    // attach socket.io
    const io = initSocketServer(httpServer);

    // connect to services
    // await redis.connect();
    await prisma.$connect();

    console.log("connected to PostgreSQL");

    // start server
    httpServer.listen(env.PORT, () => {
        console.log(`
            🚀 Server is running!
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📡 tRPC API:   http://localhost:${env.PORT}/trpc
🔌 WebSocket:  ws://localhost:${env.PORT}
🏥 Health:     http://localhost:${env.PORT}/health
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
        `)
    });


    // graceful shutdown
    const shutdown = async () => {
        console.log("shutting down gracefully...");
        await prisma.$disconnect();
        redis.disconnect();
        process.exit(1);
    };

    process.on("SIGINT", shutdown);  //ctrl+c
    process.on("SIGTERM", shutdown) //deployment shutdown

}

main().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
});