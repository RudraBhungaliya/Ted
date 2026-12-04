import {
    FastifyReply,
    FastifyRequest,
} from "fastify";
import { db } from "../db/client.js";
import { verifyToken } from "../lib/jwt.js";
import { ACCESS_COOKIE } from "../lib/cookies.js";
import { UnauthorizedError } from "../utils/error.js";
import { isSessionRevoked } from "../modules/auth/auth.session.js";

export async function authMiddleware(
    request : FastifyRequest,
    _reply : FastifyReply, 
) {
    let accessToken = request.cookies[ACCESS_COOKIE];
    if (!accessToken && request.headers.authorization) {
        const parts = request.headers.authorization.split(" ");
        if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
            accessToken = parts[1];
        }
    }

    if (!accessToken) {
        throw new UnauthorizedError("Unauthorized: Missing access token");
    }

    try {
        const payload = verifyToken(accessToken);

        const revoked = await isSessionRevoked(payload.userId);
        if (revoked) {
            throw new UnauthorizedError("Unauthorized: Session signed out");
        }
        
        const user = await db.user.findUnique({
            where: { id: payload.userId },
            select: {
                id: true,
                email: true,
                fullName: true,
            },
        });

        if (!user) {
            throw new UnauthorizedError("Unauthorized: User not found");
        }

        request.user = {
            userId: user.id,
            email: user.email,
            fullName: user.fullName || undefined,
        };
    } catch (err) {
        if (err instanceof UnauthorizedError) {
            throw err;
        }
        throw new UnauthorizedError("Unauthorized: Invalid access token");
    }
}

