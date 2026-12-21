import { DB_PATH } from "./env";
import { buildApp } from "./app";
import { openDb } from "./db";

/** Runs the SQLite backend. Settings: see .env.server.example. */
async function main() {
  const port = Number(process.env.PORT ?? 3000);
  const origin = process.env.ORIGIN ?? `http://localhost:${port}`;
  const db = openDb(DB_PATH);
  const app = await buildApp({
    db,
    origin,
    staticDir: process.env.STATIC_DIR || undefined,
    trustProxy: process.env.TRUST_PROXY === "true",
    logger: true,
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, async () => {
      await app.close();
      db.close();
      process.exit(0);
    });
  }
  // Local only by default: a reverse proxy should stand in front, to provide HTTPS.
  await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" });
  if (!db.prepare("SELECT 1 FROM players WHERE superuser = 1").get()) {
    app.log.warn("there is no superuser yet: npm run server:admin -- superuser <name>");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
