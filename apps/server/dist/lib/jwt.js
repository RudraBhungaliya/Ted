import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
function signToken(payload, type, expiresInSeconds) {
    return jwt.sign({
        userId: payload.userId,
        email: payload.email,
        type,
        // `iat` only has second precision, which is too coarse to order a
        // logout and an immediate new login.
        issuedAtMs: Date.now(),
    }, env.JWT_SECRET, {
        algorithm: "HS256",
        expiresIn: expiresInSeconds,
    });
}
function verifyTokenOfType(token, type) {
    const payload = jwt.verify(token, env.JWT_SECRET, {
        algorithms: ["HS256"],
    });
    // Tokens issued before the `type` claim existed carry no type.
    if (payload.type && payload.type !== type) {
        throw new Error(`Expected ${type} token`);
    }
    return {
        userId: payload.userId,
        email: payload.email,
        issuedAtMs: payload.issuedAtMs ?? (payload.iat ?? 0) * 1000,
    };
}
export function generateAccessToken(payload) {
    return signToken(payload, "access", 7 * 24 * 60 * 60);
}
export function generateRefreshToken(payload) {
    return signToken(payload, "refresh", REFRESH_TOKEN_TTL_SECONDS);
}
export function verifyRefreshToken(token) {
    return verifyTokenOfType(token, "refresh");
}
export function verifyToken(token) {
    return verifyTokenOfType(token, "access");
}
