/**
 * Starts the optional FastAPI service (apps/api). Creates a virtual environment
 * there on first use and reinstalls when requirements.txt changes.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const apiDir = fileURLToPath(new URL("../apps/api", import.meta.url));
const venvDir = join(apiDir, ".venv");
const isWindows = process.platform === "win32";
const python = isWindows
  ? join(venvDir, "Scripts", "python.exe")
  : join(venvDir, "bin", "python");
const stamp = join(venvDir, ".installed-requirements");
const requirements = readFileSync(join(apiDir, "requirements.txt"), "utf8");

function run(command, args) {
  const { status, error } = spawnSync(command, args, {
    cwd: apiDir,
    stdio: "inherit",
  });
  if (error?.code === "ENOENT") {
    console.error(`"${command}" was not found. Install Python 3.9 or newer.`);
  }
  if (status !== 0) process.exit(status ?? 1);
}

if (!existsSync(python)) {
  console.log("Creating apps/api/.venv ...");
  run(isWindows ? "python" : "python3", ["-m", "venv", ".venv"]);
}
if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== requirements) {
  run(python, ["-m", "pip", "install", "-q", "-r", "requirements.txt"]);
  writeFileSync(stamp, requirements);
}

// Localhost only: the service has no authentication.
const server = spawn(
  python,
  ["-m", "uvicorn", "app.main:app", "--reload", "--reload-dir", "app",
    "--host", "127.0.0.1", "--port", process.env.API_PORT ?? "8000"],
  { cwd: apiDir, stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.kill(signal));
}
server.on("exit", (code) => process.exit(code ?? 0));
