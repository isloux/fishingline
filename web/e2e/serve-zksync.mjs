// A throwaway anvil-zksync with the contracts on it, and the app as a static site.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { ledgerJson } from "../scripts/ledger-json.mjs";
import { BOSS_KEY, DIRECTOR_ADDRESS } from "./keys.mjs";

const root = resolve(import.meta.dirname, "../..");
const build = join(root, "web/build");
const node = spawn("anvil-zksync", ["--port", "8011"], { cwd: tmpdir(), stdio: "ignore" });
const stop = () => (node.kill(), process.exit());
process.on("SIGTERM", stop).on("SIGINT", stop);
await new Promise((r) => setTimeout(r, 3000));

const run = (args, env) => {
  const r = spawnSync("npx", ["hardhat", ...args, "--network", "anvilZkSync"], { cwd: root, env: { ...process.env, ...env } });
  if (r.status) throw new Error(String(r.stdout) + r.stderr);
};
// Deploying overwrites this committed file, so it is put back.
const record = join(root, "deployments/anvilZkSync.json");
const before = readFileSync(record);
let config;
try {
  run(["deploy-zksync", "--script", "001_deploy_core.ts"], { DEPLOYER_PRIVATE_KEY: BOSS_KEY });
  run(["run", "--no-compile", "scripts/paymaster-admin.ts"], { PRIVATE_KEY: BOSS_KEY, ACTION: "operator", ADDRESS: DIRECTOR_ADDRESS });
  config = ledgerJson("anvilZkSync");
} finally {
  writeFileSync(record, before);
}

const types = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (pathname === "/ledger.json") return res.setHeader("content-type", types[".json"]).end(JSON.stringify(config));
  const file = resolve(build, "." + pathname);
  const found = file.startsWith(build) && extname(file) && existsSync(file);
  res.setHeader("content-type", found ? types[extname(file)] ?? "application/octet-stream" : "text/html");
  res.end(readFileSync(found ? file : join(build, "index.html")));
}).listen(3191);
