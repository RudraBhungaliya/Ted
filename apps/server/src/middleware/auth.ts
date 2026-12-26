import {
    FastifyReply,
    FastifyRequest,
} from "fastify";
import { db } from "../db/client.js";
import { verifyToken, type VerifiedToken } from "../lib/jwt.js";
import { ACCESS_COOKIE } from "../lib/cookies.js";
import { UnauthorizedError } from "../utils/error.js";
import { isTokenRevoked } from "../modules/auth/auth.session.js";

export function readBearerToken(request : FastifyRequest) : string | undefined {
    const parts = request.headers.authorization?.split(" ") ?? [];
    return parts.length === 2 && parts[0].toLowerCase() === "bearer"
        ? parts[1]
        : undefined;
}

/** Verifies an access token's signature, expiry and revocation status. */
export async function authenticateAccessToken(
    accessToken : string,
) : Promise<VerifiedToken> {
    let payload : VerifiedToken;
    try {
        payload = verifyToken(accessToken);
    } catch {
        throw new UnauthorizedError("Unauthorized: Invalid access token");
    }

    if (await isTokenRevoked(payload.userId, payload.issuedAtMs)) {
        throw new UnauthorizedError("Unauthorized: Session signed out");
    }

    return payload;
}

export async function authMiddleware(
    request : FastifyRequest,
    _reply : FastifyReply, 
) {
    const accessToken = request.cookies[ACCESS_COOKIE] ?? readBearerToken(request);

    if (!accessToken) {
        throw new UnauthorizedError("Unauthorized: Missing access token");
    }

    const payload = await authenticateAccessToken(accessToken);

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
}
