import { redis } from "../../lib/redis.js";
import { REDIS_KEYS } from "../../config/constants.js";
import { REFRESH_TOKEN_TTL_SECONDS } from "../../lib/jwt.js";

function getRevokedKey(userId: string) {
  return `${REDIS_KEYS.SESSION}:revoked:${userId}`;
}

/**
 * Signs the user out everywhere: every token issued up to now stops working.
 * The marker outlives the longest-lived token, and a later login does not
 * remove it, so old tokens never become valid again.
 */
export async function revokeUserTokens(userId: string) {
  try {
    await redis.set(
      getRevokedKey(userId),
      Date.now().toString(),
      "EX",
      REFRESH_TOKEN_TTL_SECONDS,
    );
  } catch (err) {
    console.warn("Failed to write token revocation to Redis:", err);
  }
}

export async function isTokenRevoked(
  userId: string,
  issuedAtMs: number,
): Promise<boolean> {
  try {
    const revokedAt = await redis.get(getRevokedKey(userId));
    return Boolean(revokedAt) && issuedAtMs <= Number(revokedAt);
  } catch (err) {
    console.warn("Revocation check skipped, Redis is unavailable:", err);
    return false;
  }
}
