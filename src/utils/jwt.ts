import "dotenv/config";
import jwt from "jsonwebtoken";

export interface jwtPayload {
    userId: string;
    email: string;
    username: string
}

// create a token - called after login or register
export const signToken = (payload: jwtPayload): string => {
    return jwt.sign(payload, process.env.JWT_SECRET as string, {
        expiresIn: process.env.JWT_EXPIRES_IN
    } as jwt.SignOptions);
}

// verify token - called on every protected request.

export const verifyToken = (token: string): jwtPayload => {
    return jwt.verify(token, process.env.JWT_SECRET as string) as jwtPayload;
}

// extract token from Authorization header
// header format:"Bearer <token>"
export const extractTokenFromHeader = (authHeader?: string): string | null => {
    if (!authHeader?.startsWith("Bearer ")) return null;
    return authHeader.split(" ")[1];
}
