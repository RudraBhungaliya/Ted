import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

type JwtPayload = {// for ts for type specifying
    userId : string;
    email : string;
};

type TokenType = "access" | "refresh";

export type VerifiedToken = JwtPayload & {
    issuedAtMs : number;
};

export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

function signToken(
    payload : JwtPayload,
    type : TokenType,
    expiresInSeconds : number,
){
    return jwt.sign(
        {
            userId : payload.userId,
            email : payload.email,
            type,
            // `iat` only has second precision, which is too coarse to order a
            // logout and an immediate new login.
            issuedAtMs : Date.now(),
        },
        env.JWT_SECRET,
        {
            algorithm : "HS256",
            expiresIn : expiresInSeconds,
        },
    );
}

function verifyTokenOfType(
    token : string,
    type : TokenType,
) : VerifiedToken {
    const payload = jwt.verify(token, env.JWT_SECRET, {
        algorithms : ["HS256"],
    }) as JwtPayload & {
        type? : TokenType;
        issuedAtMs? : number;
        iat? : number;
    };

    // Tokens issued before the `type` claim existed carry no type.
    if (payload.type && payload.type !== type) {
        throw new Error(`Expected ${type} token`);
    }

    return {
        userId : payload.userId,
        email : payload.email,
        issuedAtMs : payload.issuedAtMs ?? (payload.iat ?? 0) * 1000,
    };
}

export function generateAccessToken(
    payload : JwtPayload,
) {
    return signToken(payload, "access", 7 * 24 * 60 * 60);
}

export function generateRefreshToken(
    payload : JwtPayload,
){
    return signToken(payload, "refresh", REFRESH_TOKEN_TTL_SECONDS);
}

export function verifyRefreshToken(
    token : string,
) {
    return verifyTokenOfType(token, "refresh");
}

export function verifyToken(
    token : string,
) {
    return verifyTokenOfType(token, "access");
}
