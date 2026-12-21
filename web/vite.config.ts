import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { ledgerJson } from "./scripts/ledger-json.mjs";

// Development only. NETWORK=anvilZkSync runs against contracts; otherwise requests go to
// the SQLite server on API (see README.md).
const network = process.env.NETWORK;
const api = process.env.API ?? "http://localhost:3000";

const serveConfig: Plugin = {
  name: "ledger-json",
  configureServer(server) {
    if (!network) return;
    server.middlewares.use("/ledger.json", (_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(ledgerJson(network)));
    });
  },
};

const target = { target: api, headers: { origin: new URL(api).origin } };

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: { alias: { $ledger: path("../ledger"), $lib: path("./src/lib") } },
  plugins: [
    serveConfig,
    sveltekit({
      // One page that draws every route in the browser: any static host can serve it.
      adapter: adapter({ fallback: "index.html" }),
      csp: {
        mode: "hash",
        directives: {
          "default-src": ["self"],
          "script-src": ["self"],
          "style-src": ["self", "unsafe-inline"],
          "img-src": ["self", "data:"],
          "font-src": ["self", "data:"],
          // zkSync mode talks to a node elsewhere.
          "connect-src": ["self", "https:", "http://127.0.0.1:*", "http://localhost:*"],
          "object-src": ["none"],
          "base-uri": ["none"],
        },
      },
    }),
  ],
  server: {
    fs: { allow: [".."] },
    proxy: network ? undefined : { "/api": target, "/ledger.json": target },
  },
  test: { include: ["src/**/*.test.ts"] },
} as any);
