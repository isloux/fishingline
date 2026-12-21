import { defineConfig } from "@playwright/test";

/** One tournament per backend, through the built app. See README.md for what it needs. */
export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 2,
  fullyParallel: true,
  reporter: "list",
  use: { locale: "en-GB", trace: "retain-on-failure" },
  projects: [
    { name: "sqlite", use: { baseURL: "http://localhost:3190" } },
    { name: "zksync", use: { baseURL: "http://localhost:3191" } },
  ],
  webServer: [
    { command: "node e2e/serve-sqlite.mjs", url: "http://localhost:3190/ledger.json", timeout: 60_000 },
    { command: "node e2e/serve-zksync.mjs", url: "http://localhost:3191/ledger.json", timeout: 90_000 },
  ],
});
