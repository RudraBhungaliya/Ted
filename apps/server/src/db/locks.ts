import type { Prisma } from "@prisma/client";

/**
 * Serializes transactions that read then write per-user state (quota counts,
 * subscription expiry). Held until the surrounding transaction ends.
 */
export async function lockUser(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}
