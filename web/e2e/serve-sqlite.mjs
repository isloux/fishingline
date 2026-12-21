// The real server, on a throwaway database with a superuser called boss.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const dir = mkdtempSync(join(tmpdir(), "ledger-e2e-"));
const env = {
  ...process.env,
  DB_PATH: join(dir, "ledger.db"),
  PORT: "3190",
  ORIGIN: "http://localhost:3190",
  STATIC_DIR: join(root, "web/build"),
};
const made = spawnSync("node", ["dist/server/admin.js", "superuser", "boss"], { cwd: root, env, input: "a long password\n" });
if (made.status) throw new Error(String(made.stderr));
const server = spawn("node", ["dist/server/main.js"], { cwd: root, env, stdio: ["ignore", "ignore", "inherit"] });
const stop = () => {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
  process.exit();
};
process.on("SIGTERM", stop).on("SIGINT", stop);
