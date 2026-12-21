import "./nodeVersion";
import Database from "better-sqlite3";
import { chmodSync, mkdirSync } from "fs";
import { dirname } from "path";
import { MIGRATIONS } from "./schema";

export type Db = Database.Database;

/** Opens the database, creating or upgrading it as needed. `:memory:` works for tests. */
export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  // It holds password hashes, so only the account running the server may read it.
  if (path !== ":memory:") chmodSync(path, 0o600);

  db.pragma("journal_mode = WAL");
  // Survive a power cut without losing a recorded bust, at the cost of a slower write.
  db.pragma("synchronous = FULL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  db.transaction(() => {
    const version = db.pragma("user_version", { simple: true }) as number;
    if (version > MIGRATIONS.length) {
      throw new Error(`${path} was written by a newer version of this server (schema ${version})`);
    }
    for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
    db.pragma(`user_version = ${MIGRATIONS.length}`);
  }).immediate();
  return db;
}
