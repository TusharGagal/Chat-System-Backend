import { TRPCError } from "@trpc/server";
import { includes, z } from "zod";
import { router, publicProcedure, protectedProcedure, checkRoomRole } from "../trpc/trpc"
import { id } from "zod/v4/locales";

export const roomRouter = router({
    // Create room
    // creator automatically becomes ADMIN
    create: protectedProcedure.input(z.object({
        name: z.string().min(1).max(100),
        description: z.string().max(500).optional()
    })).mutation(async ({ ctx, input }) => {
        const room = ctx.prisma.room.create({
            data: {
                name: input.name,
                description: input.description,
                members: {
                    create: {
                        userId: ctx.user.userId,
                        role: "ADMIN"
                    },
                },
            },
            include: { members: true }
        });

        return room;
    }),

    // Get my room
    myRooms: protectedProcedure.query(async ({ ctx }) => {
        return ctx.prisma.room.findMany({
            where: { members: { some: { userId: ctx.user.userId } } },
            include: {
                members: {
                    include: {
                        user: {
                            select: {
                                id: true,
                                username: true,
                                avatarURL: true,
                            }
                        }
                    }
                },
                _count: { select: { messages: true } },
            },
        })
    }),

    // get room details
    getRoom: protectedProcedure.input(z.object({
        roomId: z.string(),
    })).query(async ({ ctx, input }) => {

        await checkRoomRole(ctx.prisma, ctx.user.userId, input.roomId, "READ");

        const room = await ctx.prisma.room.findUnique({
            where: { id: input.roomId },
            include: {
                members: {
                    include: {
                        user: {
                            select: {
                                id: true,
                                username: true,
                                avatarURL: true,
                            }
                        }
                    }
                }
            }
        })
        if (!room) {
            throw new TRPCError({
                code: "NOT_FOUND",
                message: "Room not found"
            })
        };
        return room;
    }),

    // Add member
    addMember: protectedProcedure.input(z.object({
        roomId: z.string(),
        userId: z.string(),
        role: z.enum(["ADMIN", "READ", "WRITE"]).default("WRITE"),
    })).mutation(async ({ ctx, input }) => {

        await checkRoomRole(ctx.prisma, ctx.user.userId, input.roomId, "ADMIN");

        const existing = await ctx.prisma.roomMember.findUnique({
            where: {
                userId_roomId: {
                    userId: input.userId,
                    roomId: input.roomId,
                }
            }
        });

        if (existing) {
            throw new TRPCError({
                code: "CONFLICT",
                message: "User is already a member"
            })
        }
        return ctx.prisma.roomMember.create({
            data: {
                userId: input.userId,
                roomId: input.roomId,
                role: input.role
            }
        });
    }),

    // update member role
    updateMemberRole: protectedProcedure.input(z.object({
        userId: z.string(),
        roomId: z.string(),
        role: z.enum(["ADMIN", "READ", "WRITE"])
    })).mutation(async ({ ctx, input }) => {

        await checkRoomRole(ctx.prisma, ctx.user.userId, input.roomId, "ADMIN");


        if (input.userId === ctx.user.userId) {
            throw new TRPCError({
                code: "FORBIDDEN",
                message: "you cannot change your own role."
            })
        }
        return ctx.prisma.roomMember.update({
            where: {
                userId_roomId: {
                    userId: input.userId,
                    roomId: input.roomId,
                }
            },
            data: {
                role: input.role,
            }
        })
    }),

    // remove member
    removeMember: protectedProcedure.input(z.object({
        roomId: z.string(),
        userId: z.string(),
    })).mutation(async ({ ctx, input }) => {

        await checkRoomRole(ctx.prisma, ctx.user.userId, input.roomId, "ADMIN");

        return ctx.prisma.roomMember.delete({
            where: {
                userId_roomId: {
                    userId: input.userId,
                    roomId: input.roomId,
                }
            }
        });
    }),

    // Get message history
    messages: protectedProcedure.input(z.object({
        roomId: z.string(),
        cursor: z.string().optional(),
        limit: z.number().min(1).max(100).default(50),
    })).query(async ({ ctx, input }) => {
        await checkRoomRole(ctx.prisma, ctx.user.userId, input.roomId, "READ");

        const messages = await ctx.prisma.message.findMany({
            where: {
                roomId: input.roomId,
                isDeleted: false,
                ...(input.cursor ? { id: { lt: input.cursor } } : {})
            },
            include: {
                sender: {
                    select: {
                        id: true,
                        username: true,
                        avatarURL: true
                    }
                }
            },
            orderBy: { createdAt: "desc" },
            take: input.limit + 1,
        });

        const hasMore = messages.length > input.limit
        const items = hasMore ? messages.slice(0, -1) : messages;
        return {
            messages: items.reverse(),
            nextCursor: hasMore ? items[0].id : null,
        }
    }),

})
