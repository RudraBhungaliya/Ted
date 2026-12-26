import { env, isProduction } from "./env.js";
function toOrigin(value) {
    try {
        const url = new URL(value);
        // Non-http schemes report an opaque "null" origin, so keep them verbatim.
        return url.origin === "null" ? value.replace(/\/+$/, "") : url.origin;
    }
    catch {
        return value;
    }
}
const allowedOrigins = new Set([env.CLIENT_REDIRECT_URL, ...env.CORS_ORIGINS.split(",")]
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map(toOrigin));
const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
// Schemes a website cannot send: only a local Electron renderer has them.
const ELECTRON_ORIGIN = /^(file:\/\/|app:\/\/)/;
/**
 * Decides whether a browser origin may make credentialed requests.
 * A missing Origin header means a non-browser client (curl, webhooks).
 *
 * The opaque "null" origin is not allowed by default because any website can
 * produce it from a sandboxed iframe; add it to CORS_ORIGINS to opt in.
 */
export function isAllowedOrigin(origin) {
    if (!origin)
        return true;
    if (allowedOrigins.has(origin))
        return true;
    if (ELECTRON_ORIGIN.test(origin))
        return true;
    return !isProduction && LOOPBACK_ORIGIN.test(origin);
}
