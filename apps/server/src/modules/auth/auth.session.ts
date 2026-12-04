import { redis } from "../../lib/redis.js";
import { REDIS_KEYS } from "../../config/constants.js";

const SESSION_TTL = 60 * 60 * 24 * 7; // 7 days

function getSessionKey(userId: string) {
  return `${REDIS_KEYS.SESSION}:${userId}`;
}

function getRevokedKey(userId: string) {
  return `${REDIS_KEYS.SESSION}:revoked:${userId}`;
}

export async function createSession(userId: string) {
  try {
    await redis.del(getRevokedKey(userId));
    await redis.set(
      getSessionKey(userId),
      Date.now().toString(),
      "EX",
      SESSION_TTL,
    );
  } catch (err) {
    console.warn("Failed to write session to Redis:", err);
  }
}

export async function validateSession(userId: string) {
  try {
    const revoked = await redis.get(getRevokedKey(userId));
    if (revoked) {
      return false;
    }
    const session = await redis.get(getSessionKey(userId));
    return !!session;
  } catch (err) {
    console.warn("Failed to read session from Redis:", err);
    return true;
  }
}

export async function isSessionRevoked(userId: string): Promise<boolean> {
  try {
    const revoked = await redis.get(getRevokedKey(userId));
    return !!revoked;
  } catch {
    return false;
  }
}

export async function deleteSession(userId: string) {
  try {
    await redis.del(getSessionKey(userId));
    await redis.set(
      getRevokedKey(userId),
      Date.now().toString(),
      "EX",
      SESSION_TTL,
    );
  } catch (err) {
    console.warn("Failed to delete session from Redis:", err);
  }
}
