import { ethers } from "hardhat";
import { FastifyInstance } from "fastify";
import { ContractLedger, HttpLedger, Ledger, LedgerError } from "../../ledger";
import { buildApp, AppOptions } from "../../server/app";
import { openDb, Db } from "../../server/db";
import { SqliteLedger } from "../../server/sqliteLedger";

export const PASSWORD = "correct horse battery";

/** One backend with its people signed in. players[i] is called `player<i>`. */
export interface World {
  superuser: Ledger;
  director: Ledger;
  players: Ledger[];
  /** Not a known player. */
  stranger: Ledger;
  close(): Promise<void>;
}

const names = (n: number) => ["superuser", "director", ...Array.from({ length: n }, (_, i) => `player${i}`)];

export async function contractWorld(n: number): Promise<World> {
  const signers = await ethers.getSigners();
  const registry = await (await ethers.getContractFactory("PlayerRegistry")).deploy(signers[0].address);
  const manager = await (
    await ethers.getContractFactory("TournamentManager")
  ).deploy(signers[0].address, await registry.getAddress());
  const opts = {
    provider: ethers.provider as any,
    registry: await registry.getAddress(),
    manager: await manager.getAddress(),
    fromBlock: await ethers.provider.getBlockNumber(),
  };
  const people = names(n).map((_, i) => new ContractLedger({ ...opts, signer: signers[i] as any }));
  for (const [i, name] of names(n).entries()) await people[i].claimUsername(name);
  const [superuser, director, ...players] = people;
  return {
    superuser,
    director,
    players,
    stranger: new ContractLedger({ ...opts, signer: signers[n + 2] as any }),
    close: async () => {},
  };
}

export async function sqliteWorld(n: number, db: Db = openDb(":memory:")): Promise<World & { db: Db }> {
  const ledger = new SqliteLedger(db);
  const ids = names(n).map((name) => ledger.createPlayer(name, "no password"));
  db.prepare("UPDATE players SET superuser = 1 WHERE user_id = ?").run(ids[0]);
  const [superuser, director, ...players] = ids.map((id) => ledger.as(id));
  return { superuser, director, players, stranger: ledger.as(null), db, close: async () => void db.close() };
}

export const ORIGIN = "http://ledger.test";

/** What a browser does for HttpLedger: keep the cookie and send the page's Origin. */
export function browser(base: string, origin = ORIGIN) {
  const state = { cookie: "", setCookie: "" };
  const fetchLike = (async (url: string, init: RequestInit) => {
    const res = await fetch(url, { ...init, headers: { ...init.headers, origin, cookie: state.cookie } });
    const set = res.headers.get("set-cookie");
    if (set) {
      state.setCookie = set;
      state.cookie = set.split(";")[0];
    }
    return res;
  }) as typeof fetch;
  return { ledger: new HttpLedger({ apiUrl: `${base}/api`, fetch: fetchLike }), state };
}

export async function startServer(opts: Partial<AppOptions> = {}) {
  const db = opts.db ?? openDb(":memory:");
  const app: FastifyInstance = await buildApp({ origin: ORIGIN, ...opts, db });
  const base = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    db,
    base,
    visitor: (origin?: string) => browser(base, origin),
    close: async () => {
      await app.close();
      if (db.open) db.close();
    },
  };
}

export async function httpWorld(n: number): Promise<World> {
  const generous = { requests: 1e6, logins: 1e6, signUps: 1e6 };
  const server = await startServer({ limits: generous });
  const people: HttpLedger[] = [];
  for (const name of names(n)) {
    const { ledger } = server.visitor();
    const id = await ledger.signUp(name, PASSWORD);
    if (name === "superuser") server.db.prepare("UPDATE players SET superuser = 1 WHERE user_id = ?").run(id);
    people.push(ledger);
  }
  const [superuser, director, ...players] = people;
  return { superuser, director, players, stranger: server.visitor().ledger, close: server.close };
}

/** The error code of a refused call, or "ok". Anything but a LedgerError is a bug. */
export async function outcome(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return "ok";
  } catch (e) {
    if (e instanceof LedgerError) return e.code;
    throw e;
  }
}
