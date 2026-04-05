import { Server as HttpServer } from "http";
import { Server as SocketServer, Socket } from "socket.io";
import { verifyToken } from "../utils/jwt";
import prisma from "../config/prisma";
import { typingKeys } from "../config/redis";
import { env } from "../config/env";


interface SendMessagePaylod {
    roomId: string;
    type: "TEXT" | "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT";
    content?: string;
    fileUrl?: string;
    fileName?: string;
    fileMimeType?: string;
    fileSizeBytes?: number;
}

interface SocketData {
    userId: string;
    username: string;
    email: string;
}

export const initSocketServer = (httpServer: HttpServer) => {
    const io = new SocketServer(httpServer, {
        cors: {
            origin: "*",
            methods: ["GET", "POST"],
            credentials: true,
        }
    })

    io.use(async (socket, next) => {
        try {
            const token = socket.handshake.auth?.token;
            if (!token) {
                return next(new Error("Authentication token missing"));
            }

            const payload = verifyToken(token);

            socket.data.userId = payload.userId;
            socket.data.username = payload.username;
            socket.data.email = payload.email;

            next();

        } catch (error) {
            next(new Error("Invalid or expired token"));
        }
    });

    io.on("connection", (socket: Socket & { data: SocketData }) => {
        console.log(`connected: ${socket.data.username}`);

        // Join room
        socket.on("room:join", async (roomId: string) => {
            try {
                const membership = await getMembership(socket.data.userId, roomId);
                if (!membership) {
                    socket.emit("error", { message: "You are not a member of this room" });
                }

                await socket.join(roomId);
                console.log(`${socket.data.username} join room ${roomId}`);

            } catch (error) {
                socket.emit("error", { message: "Failed to join room" });
            }
        });

        socket.on("room:leave", async (roomId: string) => {
            await socket.leave(roomId);
            await typingKeys.clearTyping(roomId, socket.data.userId);
            await broadcastTyping(io, roomId, socket.id);
            console.log(`${socket.data.username} left room ${roomId}`);
        })

        // Send Message
        socket.on("message:send", async (payload: SendMessagePaylod) => {
            try {
                const membership = await getMembership(socket.data.userId, payload.roomId);

                if (!membership || membership.role === "READ") {
                    socket.emit("error", {
                        message: "You do not have permission to send messages",
                    });
                    return;
                }

                if (payload.type === "TEXT" && !payload.content?.trim()) {
                    socket.emit("error", { message: "Text message cannot be empty" });
                    return;
                }

                if (payload.type !== "TEXT" && !payload.fileUrl) {
                    socket.emit("error", { message: "File URL is required for media messages" });
                    return;
                }

                const message = await prisma.message.create({
                    data: {
                        type: payload.type,
                        content: payload.content ?? null,
                        fileUrl: payload.fileUrl ?? null,
                        fileName: payload.fileName ?? null,
                        fileMimeType: payload.fileName ?? null,
                        fileSizeBytes: payload.fileSizeBytes ?? null,
                        senderId: socket.data.userId,
                        roomId: payload.roomId
                    },
                    include: {
                        sender: {
                            select: {
                                id: true,
                                username: true,
                                avatarURL: true,
                            }
                        }
                    }
                });
                io.to(payload.roomId).emit("message:new", {
                    id: message.id,
                    roomId: message.roomId,
                    type: message.type,
                    content: message.content,
                    fileUrl: message.fileUrl,
                    fileName: message.fileName,
                    fileSizeBytes: message.fileSizeBytes,
                    createdAt: message.createdAt,
                    sender: message.sender
                })

                await typingKeys.clearTyping(payload.roomId, socket.data.userId);
                await broadcastTyping(io, payload.roomId, socket.id);

            } catch (error) {
                console.error("message:send error", error);
                socket.emit("error", { message: "Failed to send message" });
            }
        });

        // Delete messages
        socket.on("message:delete", async (payload: { messageId: string, roomId: string }) => {
            try {
                const message = await prisma.message.findUnique({
                    where: { id: payload.messageId }
                });
                if (!message) {
                    socket.emit("error", { message: "Message not found" });
                }
                // only sender and admin can delete the message.
                const membership = await getMembership(socket.data.userId, payload.roomId);
                const isAdmin = membership?.role === "ADMIN";
                const isSender = message?.senderId === socket.data.userId;

                if (!isAdmin && !isSender) {
                    socket.emit("error", { message: "You cannot delete this message." });
                    return;
                }
                await prisma.message.update({
                    where: { id: payload.messageId },
                    data: { isDeleted: true }
                });

                io.to(payload.roomId).emit("message:deleted", {
                    messageId: payload.messageId,
                    roomId: payload.roomId
                })

            } catch (error) {
                socket.emit("error", { message: "Failed to delete the message" });
            }
        });

        // Start typing
        socket.on("typing:start", async (payload: { roomId: string }) => {
            try {
                await typingKeys.setTyping(
                    payload.roomId,
                    socket.data.userId,
                    socket.data.username,
                );

                await broadcastTyping(io, payload.roomId, socket.id);

            } catch (error) {
                console.error("typing:start error:", error);
            }
        });

        // Stop typing
        socket.on("typing:stop", async (payload: { roomId: string }) => {
            try {
                await typingKeys.clearTyping(payload.roomId, socket.data.userId);
                await broadcastTyping(io, payload.roomId, socket.id)
            } catch (error) {
                console.error("typing:stop error", error);
            }
        })

        // cleanup when user disconnect
        socket.on("disconnected", async () => {
            console.log(`Disconnected: ${socket.data.username}`);

            const rooms = Array.from(socket.rooms).filter(
                (r) => r !== socket.id
            );

            for (const roomId of rooms) {
                await typingKeys.clearTyping(roomId, socket.data.userId);
                await broadcastTyping(io, roomId, socket.id);
            }
        });
    });

    return io;
};

async function broadcastTyping(io: SocketServer, roomId: string, excludeSocketId: string) {
    const typingUsers = await typingKeys.getTypingUsers(roomId);

    if (excludeSocketId) {
        // Send to everyone EXCEPT the person who is typing
        io.to(roomId).except(excludeSocketId).emit("typing:update", { roomId, typingUsers });
    } else {
        io.to(roomId).emit("typing:update", { roomId, typingUsers });
    }
};

const getMembership = async (userId: string, roomId: string) => {
    const membership = await prisma.roomMember.findUnique({
        where: {
            userId_roomId: { userId, roomId },
        },
    });

    if (!membership) {
        throw new Error("You are not a member of this room");
    }

    return membership;
};