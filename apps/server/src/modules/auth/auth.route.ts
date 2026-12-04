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
    createSession,
    deleteSession,
    isSessionRevoked,
} from "./auth.session.js";

import { getUserQuotaOverview } from "../usage/usage.service.js";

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
} from "../../middleware/auth.js";

import { env } from "../../config/env.js";

import {
    exchangeGoogleCodeForTokens,
    getGoogleUserProfile,
} from "../../lib/oauth.js";

export async function authRoutes(
    app : FastifyInstance,
){
    app.get(
        "/google",
        async (_, reply) => {
            if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
                return reply.redirect(`${env.CLIENT_REDIRECT_URL}/login?error=google_not_configured`);
            }
            const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${env.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(env.GOOGLE_REDIRECT_URI)}&response_type=code&scope=openid%20profile%20email&prompt=select_account`;
            return reply.redirect(authUrl);
        }
    );

    app.get(
        "/google/callback",
        async (request, reply) => {
            const { code } = request.query as { code?: string };
            if (!code) {
                return reply.redirect(`${env.CLIENT_REDIRECT_URL}/login?error=no_code`);
            }
            try {
                const tokens = await exchangeGoogleCodeForTokens(code);
                const profile = await getGoogleUserProfile(tokens.access_token);
                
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
                let token = (request as any).cookies?.[ACCESS_COOKIE];
                if (!token && request.headers.authorization) {
                    const parts = request.headers.authorization.split(" ");
                    if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
                        token = parts[1];
                    }
                }
                if (token) {
                    const payload = verifyToken(token);
                    if (payload?.userId) {
                        await deleteSession(payload.userId);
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
            const quota = await getUserQuotaOverview(request.user!.userId);

            return reply.send({
                success: true,
                data: {
                    ...request.user,
                    quota,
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

            const revoked = await isSessionRevoked(payload.userId);
            if (revoked) {
                return reply.status(401).send({
                    success: false,
                    message: "Session has been signed out",
                });
            }

            await createSession(payload.userId);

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

                    secure: false,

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

