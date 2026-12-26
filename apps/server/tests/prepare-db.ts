/** Applies the migrations and seed data to the E2E database, which must exist. */
import { spawnSync } from "node:child_process";
import { e2eDatabaseUrl, serverDir } from "./database.js";

const env = { ...process.env, DATABASE_URL: e2eDatabaseUrl() };

for (const args of [["prisma", "migrate", "deploy"], ["tsx", "src/db/seed.ts"]]) {
  const { status } = spawnSync("pnpm", ["exec", ...args], {
    cwd: serverDir,
    env,
    stdio: "inherit",
  });
  if (status !== 0) process.exit(status ?? 1);
}
