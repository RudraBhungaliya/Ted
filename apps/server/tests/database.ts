import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

export const serverDir = fileURLToPath(new URL("..", import.meta.url));
dotenv.config({ path: `${serverDir}.env`, quiet: true });

/** E2E_DATABASE_URL, or DATABASE_URL with "_e2e" appended to the name. */
export function e2eDatabaseUrl(): string {
  if (process.env.E2E_DATABASE_URL) return process.env.E2E_DATABASE_URL;
  if (!process.env.DATABASE_URL) {
    throw new Error("Set E2E_DATABASE_URL or DATABASE_URL.");
  }
  const url = new URL(process.env.DATABASE_URL);
  url.pathname += "_e2e";
  return url.toString();
}
