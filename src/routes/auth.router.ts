import { TRPCError } from "@trpc/server";
import bcrypt from "bcryptjs"
import { z } from "zod";
import { router, publicProcedure, protectedProcedure } from "../trpc/trpc";
import { signToken } from "../utils/jwt";
import prisma from "../config/prisma";

export const authRouter = router({
    // Register

    register: publicProcedure.input(z.object({
        email: z.email(),
        username: z.string().min(3).max(20),
        password: z.string().min(8),
    })).mutation(async ({ ctx, input }) => {
        // check if email or username already exists or not.
        const existing = await ctx.prisma.user.findFirst({
            where: {
                OR: [
                    { email: input.email },
                    { username: input.username },
                ],
            },
        })

        if (existing) {
            throw new TRPCError({
                code: "CONFLICT",
                message: "Email or username already exist"
            })
        }
        const hashPassword = await bcrypt.hash(input.password, 10);
        const user = await ctx.prisma.user.create({
            data: {
                email: input.email,
                username: input.username,
                password: hashPassword,
            },
            select: {
                id: true,
                email: true,
                username: true,
                createdAt: true
            }
        });
        const token = signToken({
            userId: user.id,
            email: user.email,
            username: user.username,
        })

        return { user, token }
    }),

    // Login
    login: publicProcedure.input(z.object({
        email: z.email(),
        password: z.string(),
    })).mutation(async ({ ctx, input }) => {
        const user = await ctx.prisma.user.findUnique({
            where: { email: input.email },
        });
        const isValid = user && (await bcrypt.compare(input.password, user.password))
        if (!isValid) {
            throw new TRPCError({
                code: "UNAUTHORIZED",
                message: "Invalid email or password"
            })
        }
        const token = signToken({
            userId: user.id,
            email: user.email,
            username: user.username
        });

        return {
            user: {
                id: user.id,
                email: user.email,
                username: user.username
            },
            token,
        }

    }),

    // get current user
    me: protectedProcedure.query(async ({ ctx }) => {
        const user = await ctx.prisma.user.findUnique({
            where: { id: ctx.user.userId },
            select: {
                id: true,
                email: true,
                username: true,
                avatarURL: true,
                createdAt: true,
            }
        });

        if (!user) {
            throw new TRPCError({
                code: "NOT_FOUND",
                message: "User not found"
            });
        }

        return user;
    })


})