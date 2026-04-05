import { initTRPC, TRPCError } from "@trpc/server";
import { CreateExpressContextOptions } from "@trpc/server/adapters/express"
import prisma from "../config/prisma";
import { verifyToken, extractTokenFromHeader } from "../utils/jwt";
import { raw } from "express";
import z from "zod";

// step-1 define context
export const createContext = ({ req, res }: CreateExpressContextOptions) => {
    const token = extractTokenFromHeader(req.headers.authorization);
    let user: {
        userId: string;
        email: string;
        username: string;
    } | null = null;
    if (token) {
        try {
            user = verifyToken(token);
        } catch (error) {
            user = null;
        }
    }

    return { req, res, user, prisma };
}

export type Context = Awaited<ReturnType<typeof createContext>>;

// step-2 intialize trpc

const t = initTRPC.context<Context>().create();

export const router = t.router;

// everyone can call this {login,register}
export const publicProcedure = t.procedure;

// step-3 protected procedure
// throw error is user is not logged in

export const protectedProcedure = t.procedure.use(({ ctx, next }) => {
    if (!ctx.user) {
        throw new TRPCError({
            code: "UNAUTHORIZED",
            message: "You must be logged in",
        })
    }

    return next({ ctx: { ...ctx, user: ctx.user } });
})

// step-4 Role guard
// Checks if user has the required role in a room
// Usage: createRoomProcedure("ADMIN") — only admins
//        createRoomProcedure("WRITE") — admins + writers
//        createRoomProcedure("READ")  — all members

type Role = "ADMIN" | "WRITE" | "READ";

const ROLE_HIERARCHY: Record<Role, number> = {
    ADMIN: 3,
    WRITE: 2,
    READ: 1,
}

export const checkRoomRole = async (
    prismaClient: typeof prisma,
    userId: string,
    roomId: string,
    minimumRole: Role
) => {
    const membership = await prismaClient.roomMember.findUnique({
        where: {
            userId_roomId: { userId, roomId },
        },
    });

    if (!membership) {
        throw new TRPCError({
            code: "FORBIDDEN",
            message: "You are not a member of this room",
        });
    }

    if (ROLE_HIERARCHY[membership.role as Role] < ROLE_HIERARCHY[minimumRole]) {
        throw new TRPCError({
            code: "FORBIDDEN",
            message: `This action requires ${minimumRole} role or higher`,
        });
    }

    return membership;
};