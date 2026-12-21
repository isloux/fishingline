import { DB_PATH } from "./env";
import { chmodSync, existsSync } from "fs";
import { createInterface } from "readline";
import { Writable } from "stream";
import { userIdFor } from "../ledger/hash";
import { checkUsername } from "../ledger/username";
import { hashPassword } from "./auth";
import { openDb } from "./db";
import { SqliteLedger } from "./sqliteLedger";

const USAGE = `Usage: npm run server:admin -- <command>

  superuser <name>                  make <name> a superuser, creating the account if needed
  revoke <name>                     take superuser rights away
  password <name> <reason>          set a new password and sign <name> out everywhere
  backup <file>                     copy the database, safely while the server runs

Passwords are asked for, or read from standard input. The database is DB_PATH.`;

/** Never an argument: those end up in the shell history and the process list. */
function askPassword(): Promise<string> {
  const muted = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: process.stdin.isTTY });
  if (process.stdin.isTTY) process.stderr.write("Password: ");
  return new Promise((done, fail) => {
    rl.once("line", (line) => {
      done(line);
      rl.close();
      if (process.stdin.isTTY) process.stderr.write("\n");
    });
    rl.once("close", () => fail(new Error("no password given")));
  });
}

async function main() {
  const [command, arg, ...rest] = process.argv.slice(2);
  if (!command || !arg || !["superuser", "revoke", "password", "backup"].includes(command)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  // Only `superuser` may start a new database; elsewhere a missing one is a wrong path.
  if (command !== "superuser" && !existsSync(DB_PATH)) throw new Error(`no database at ${DB_PATH}`);

  const db = openDb(DB_PATH);
  try {
    if (command === "backup") {
      if (existsSync(arg)) throw new Error(`${arg} already exists`);
      await db.backup(arg);
      chmodSync(arg, 0o600);
      console.log(`backed up ${DB_PATH} to ${arg}`);
      return;
    }

    const ledger = new SqliteLedger(db);
    const id = userIdFor(checkUsername(arg));
    const exists = () => !!db.prepare("SELECT 1 FROM players WHERE user_id = ?").get(id);
    if (command === "superuser") {
      if (!exists()) ledger.createPlayer(arg, await hashPassword(await askPassword()));
      db.prepare("UPDATE players SET superuser = 1 WHERE user_id = ?").run(id);
      console.log(`${arg} is a superuser  (${id})`);
      return;
    }
    if (!exists()) throw new Error(`no player named ${arg}`);
    if (command === "revoke") {
      db.prepare("UPDATE players SET superuser = 0 WHERE user_id = ?").run(id);
      console.log(`${arg} is no longer a superuser`);
    } else {
      const reason = rest.join(" ");
      if (!reason) throw new Error("give a reason; it is published in the event history");
      ledger.resetPassword(id, await hashPassword(await askPassword()), reason);
      console.log(`new password set for ${arg}`);
    }
  } finally {
    db.close();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
