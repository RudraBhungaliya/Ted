import {
    FastifyInstance,// router instance
} from "fastify";

import {
    signupSchema,
    loginSchema,
} from "./auth.schema.js";

import {
    signup,
    login,
    loginOrSignupWithGoogle,
} from "./auth.service.js";

import {
    validateSchema,
} from "../../utils/validate.js";

import {
    verifyRefreshToken,
    verifyToken,
    generateAccessToken,
} from "../../lib/jwt.js";

import {
    revokeUserTokens,
    isTokenRevoked,
} from "./auth.session.js";

import { getUserUsageOverview } from "../usage/usage.service.js";

import {
    ACCESS_COOKIE,
    REFRESH_COOKIE,
} from "../../lib/cookies.js";

import {
    setAuthCookies,
    clearAuthCookie,
} from "../../lib/cookies.js";

import {
    authMiddleware,
    readBearerToken,
} from "../../middleware/auth.js";

import { randomBytes } from "node:crypto";
import { env, isProduction } from "../../config/env.js";

import {
    exchangeGoogleCodeForTokens,
    getGoogleUserProfile,
} from "../../lib/oauth.js";

const OAUTH_STATE_COOKIE = "ted_oauth_state";

export async function authRoutes(
    app : FastifyInstance,
){
    app.get(
        "/google",
        async (_, reply) => {
            if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
                return reply.redirect(`${env.CLIENT_REDIRECT_URL}/login?error=google_not_configured`);
            }
            // Ties the callback to the browser that started the login.
            const state = randomBytes(16).toString("hex");
            (reply as any).setCookie(OAUTH_STATE_COOKIE, state, {
                path: "/api/auth/google",
                httpOnly: true,
                secure: isProduction,
                sameSite: "lax",
                maxAge: 10 * 60,
            });
            const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${env.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(env.GOOGLE_REDIRECT_URI)}&response_type=code&scope=openid%20profile%20email&prompt=select_account&state=${state}`;
            return reply.redirect(authUrl);
        }
    );

    app.get(
        "/google/callback",
        async (request, reply) => {
            const { code, state } = request.query as { code?: string; state?: string };
            const expectedState = request.cookies[OAUTH_STATE_COOKIE];
            (reply as any).clearCookie(OAUTH_STATE_COOKIE, { path: "/api/auth/google" });
            if (!state || state !== expectedState) {
                return reply.redirect(`${env.CLIENT_REDIRECT_URL}/login?error=invalid_state`);
            }
            if (!code) {
                return reply.redirect(`${env.CLIENT_REDIRECT_URL}/login?error=no_code`);
            }
            try {
                const tokens = await exchangeGoogleCodeForTokens(code);
                const profile = await getGoogleUserProfile(tokens.access_token);
                if (!profile.email_verified) {
                    return reply.redirect(`${env.CLIENT_REDIRECT_URL}/login?error=email_not_verified`);
                }
                
                const result = await loginOrSignupWithGoogle({
                    sub: profile.sub,
                    name: profile.name,
                    email: profile.email,
                });

                setAuthCookies(reply, result.accessToken, result.refreshToken);

                return reply.redirect(`${env.CLIENT_REDIRECT_URL}/`);
            } catch (err) {
                console.error("Google Auth error:", err);
                return reply.redirect(`${env.CLIENT_REDIRECT_URL}/login?error=auth_failed`);
            }
        }
    );
    app.post(
        "/signup",
        async (request, reply) => {
            const body = validateSchema(
                signupSchema,
                request.body,
            );

            const result = await signup(body);

            setAuthCookies(reply, result.accessToken, result.refreshToken);

            return reply.send({
                success: true,
                data: {
                    user: result.user,
                    accessToken: result.accessToken,
                    refreshToken: result.refreshToken,
                },
            });
        }
    );

    app.post(
        "/login",
        async (request, reply) => {
            const body = validateSchema(
                loginSchema,
                request.body,
            );

            const result = await login(body);

            setAuthCookies(reply, result.accessToken, result.refreshToken);

            return reply.send({
                success: true,
                data: {
                    user: result.user,
                    accessToken: result.accessToken,
                    refreshToken: result.refreshToken,
                },
            });
        }
    );

    app.post(
        "/logout",
        async (request, reply) => {
            try {
                const token = request.cookies[ACCESS_COOKIE] ?? readBearerToken(request);
                if (token) {
                    const payload = verifyToken(token);
                    // An already revoked token must not sign out newer logins.
                    if (!(await isTokenRevoked(payload.userId, payload.issuedAtMs))) {
                        await revokeUserTokens(payload.userId);
                    }
                }
            } catch {
                // Token might already be expired; still clear cookies
            }

            clearAuthCookie(
                reply
            );

            return reply.send({
                success: true,
            });

        }
    );

    app.get(
        "/me",
        {
            preHandler: authMiddleware,
        },
        async (request, reply) => {
            const usage = await getUserUsageOverview(request.user!.userId);

            return reply.send({
                success: true,
                data: {
                    ...request.user,
                    usage,
                },
            });

        }
    );

    app.post(
    "/refresh",
    async (request, reply) => {

        try {

            const refreshToken =
                (request as any).cookies[
                    REFRESH_COOKIE
                ];

            if (!refreshToken) {

                return reply.status(401).send({
                    success: false,
                    message:
                        "Missing refresh token",
                });

            }

            const payload =
                verifyRefreshToken(
                    refreshToken
                );

            const revoked = await isTokenRevoked(payload.userId, payload.issuedAtMs);
            if (revoked) {
                return reply.status(401).send({
                    success: false,
                    message: "Session has been signed out",
                });
            }

            const accessToken =
                generateAccessToken({
                    userId:
                        payload.userId,
                    email: 
                        payload.email,
                });

            (reply as any).setCookie(
                ACCESS_COOKIE,
                accessToken,
                {
                    path: "/",

                    httpOnly: true,

                    secure: isProduction,

                    sameSite: "lax",

                    maxAge: 7 * 24 * 60 * 60,
                }
            );

            return reply.send({
                success: true,
                accessToken,
            });

        } catch {

            return reply.status(401).send({
                success: false,
                message:
                    "Invalid refresh token",
            });
        }
    }
);
}

