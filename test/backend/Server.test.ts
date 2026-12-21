import { expect } from "chai";
import * as hre from "hardhat";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ContractLedger, HttpLedger, createLedger, userIdFor, verifyTournament } from "../../ledger";
import * as abis from "../../ledger/contract/abi";
import { openDb } from "../../server/db";
import { SqliteLedger } from "../../server/sqliteLedger";
import { ORIGIN, PASSWORD, outcome, sqliteWorld, startServer } from "../helpers/backends";

const NEW_PASSWORD = "another long password";

describe("SQLite server", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let dir: string;

  before(function () {
    if (hre.network.name !== "hardhat") this.skip();
  });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ledger-test-"));
    server = await startServer();
  });
  afterEach(async () => {
    await server?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
    fetch(`${server.base}/api/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const promote = (id: string) => server.db.prepare("UPDATE players SET superuser = 1 WHERE user_id = ?").run(id);

  describe("accounts", () => {
    it("signs up, out and in again", async () => {
      const { ledger } = server.visitor();
      expect(await ledger.me()).to.equal(null);
      const id = await ledger.signUp("Zoe", PASSWORD);
      expect(id).to.equal(userIdFor("zoe"));
      expect((await ledger.me())!.userId).to.equal(id);
      await ledger.signOut();
      expect(await ledger.me()).to.equal(null);
      expect(await outcome(ledger.signIn("zoe", "wrong password!"))).to.equal("InvalidCredentials");
      expect(await outcome(ledger.signIn("nobody", PASSWORD))).to.equal("InvalidCredentials");
      await ledger.signIn("ZOE", PASSWORD);
      expect((await ledger.me())!.userId).to.equal(id);
    });

    it("refuses taken, lookalike-prone and malformed names, and short passwords", async () => {
      const { ledger } = server.visitor();
      await ledger.signUp("zoe", PASSWORD);
      expect(await outcome(ledger.signUp("ZOE", PASSWORD))).to.equal("UsernameTaken");
      for (const bad of ["zo", "zoe\u0000x", "z\u043ee", "zoe ", "x".repeat(32), "", null, 5] as any[]) {
        expect(await outcome(ledger.signUp(bad, PASSWORD)), JSON.stringify(bad)).to.equal("InvalidUsername");
      }
      expect(await outcome(ledger.signUp("max", "short"))).to.equal("InvalidPassword");
    });

    it("lets only one of two simultaneous sign-ups have the name", async () => {
      const codes = await Promise.all([1, 2].map(() => outcome(server.visitor().ledger.signUp("zoe", PASSWORD))));
      expect(codes.sort()).to.deep.equal(["UsernameTaken", "ok"]);
    });

    it("stores neither passwords nor session tokens, and never returns the hash", async () => {
      const v = server.visitor();
      const id = await v.ledger.signUp("zoe", PASSWORD);
      const stored = JSON.stringify([
        server.db.prepare("SELECT * FROM players").all(),
        server.db.prepare("SELECT * FROM sessions").all(),
      ]);
      expect(stored).to.include("$argon2id$");
      expect(stored).to.not.include(PASSWORD);
      expect(stored).to.not.include(v.state.cookie.split("=")[1]);
      expect(JSON.stringify(await v.ledger.playerOf(id))).to.not.include("argon2");
      expect(v.state.setCookie).to.match(/HttpOnly/i).and.to.match(/SameSite=Lax/i);
    });

    it("uses a Secure, host-bound cookie over https", async () => {
      const https = await startServer({ origin: "https://poker.example" });
      try {
        const v = https.visitor("https://poker.example");
        await v.ledger.signUp("zoe", PASSWORD);
        expect(v.state.setCookie).to.match(/^__Host-ledger=/).and.to.match(/; Secure/i);
      } finally {
        await https.close();
      }
    });

    it("signs out other sessions when the password changes", async () => {
      const a = server.visitor().ledger;
      const b = server.visitor().ledger;
      await a.signUp("zoe", PASSWORD);
      await b.signIn("zoe", PASSWORD);
      expect(await outcome(a.changePassword("wrong password!", NEW_PASSWORD))).to.equal("InvalidCredentials");
      await a.changePassword(PASSWORD, NEW_PASSWORD);
      expect(await a.me()).to.not.equal(null);
      expect(await b.me()).to.equal(null);
      expect(await outcome(b.signIn("zoe", PASSWORD))).to.equal("InvalidCredentials");
      await b.signIn("zoe", NEW_PASSWORD);
    });

    it("lets only the superuser recover an account, on the record", async () => {
      const boss = server.visitor().ledger;
      const zoe = server.visitor().ledger;
      const thief = server.visitor().ledger;
      promote(await boss.signUp("boss", PASSWORD));
      const id = await zoe.signUp("zoe", PASSWORD);
      await thief.signUp("thief", PASSWORD);
      expect(await outcome(thief.recoverAccount(id, NEW_PASSWORD, "mine"))).to.equal("OwnableUnauthorizedAccount");
      expect(await outcome(server.visitor().ledger.recoverAccount(id, NEW_PASSWORD, "x"))).to.equal("NotAuthenticated");

      await boss.recoverAccount(id, NEW_PASSWORD, "forgot it");
      expect(await zoe.me()).to.equal(null);
      await zoe.signIn("zoe", NEW_PASSWORD);
      const [e] = await zoe.events({ names: ["PlayerRecovered"] });
      expect(e.args).to.include({ userId: id, reason: "forgot it" });
      expect(JSON.stringify(e)).to.not.include(NEW_PASSWORD);
    });

    it("refuses expired and made-up sessions", async () => {
      const v = server.visitor();
      await v.ledger.signUp("zoe", PASSWORD);
      server.db.prepare("UPDATE sessions SET expires_at = ?").run(Date.now() - 1);
      expect(await outcome(v.ledger.register(0))).to.equal("NotAuthenticated");
      v.state.cookie = "ledger=made-up";
      expect(await outcome(v.ledger.register(0))).to.equal("NotAuthenticated");
    });
  });

  describe("requests", () => {
    it("refuses writes from other sites, or without an Origin", async () => {
      const v = server.visitor();
      await v.ledger.signUp("zoe", PASSWORD);
      for (const headers of [{ origin: "https://evil.example" }, {}] as Record<string, string>[]) {
        for (const [path, body] of [
          ["ledger/register", { args: [0] }],
          ["auth/logout", {}],
          ["auth/login", { username: "zoe", password: PASSWORD }],
        ] as [string, unknown][]) {
          const res = await post(path, body, { ...headers, cookie: v.state.cookie });
          expect(res.status, path).to.equal(403);
          expect((await res.json()).error.code).to.equal("ForeignOrigin");
        }
      }
      expect(await v.ledger.me()).to.not.equal(null);
    });

    it("exposes nothing but the ledger's methods", async () => {
      for (const m of ["resetPassword", "createPlayer", "recoverPlayer", "as", "constructor", "db", "write", "emit"]) {
        expect((await post(`ledger/${m}`, { args: [] })).status, m).to.equal(404);
      }
    });

    it("answers malformed requests with a clean error", async () => {
      expect((await post("ledger/tournament", "{oops")).status).to.equal(400);
      expect((await post("ledger/tournament", {})).status).to.equal(400);
      expect((await post("ledger/tournament", { args: [1, 2, 3] })).status).to.equal(400);
      expect((await post("ledger/tournament", { args: ["1 OR 1=1"] })).status).to.equal(400);
      expect((await post("ledger/events", { args: [{ names: ["x') OR 1=1 --"] }] })).status).to.equal(400);
      expect((await post("ledger/tournament", { args: ["x".repeat(200_000)] })).status).to.equal(413);
    });

    it("limits password guesses for one name, without locking out others", async () => {
      const { ledger } = server.visitor();
      await ledger.signUp("zoe", PASSWORD);
      await ledger.signUp("max", PASSWORD);
      const codes = await Promise.all(
        Array.from({ length: 12 }, () => outcome(ledger.signIn("zoe", "wrong password!")))
      );
      expect(codes.filter((c) => c === "RateLimited")).to.have.length(2);
      expect(await outcome(ledger.signIn("zoe", PASSWORD))).to.equal("RateLimited");
      expect(await outcome(ledger.signIn("max", PASSWORD))).to.equal("ok");
    });

    it("limits requests from one address", async () => {
      const strict = await startServer({ limits: { requests: 3 } });
      try {
        const { ledger } = strict.visitor();
        for (let i = 0; i < 3; i++) await ledger.seasonCount();
        expect(await outcome(ledger.seasonCount())).to.equal("RateLimited");
      } finally {
        await strict.close();
      }
    });

    it("serves the frontend and tells it which backend this is", async () => {
      const site = join(dir, "site");
      mkdirSync(site);
      writeFileSync(join(site, "index.html"), "<h1>app</h1>");
      writeFileSync(join(dir, "secret.txt"), "secret");
      const s = await startServer({ staticDir: site });
      try {
        expect(await (await fetch(`${s.base}/tournaments/3`)).text()).to.equal("<h1>app</h1>");
        expect(await (await fetch(`${s.base}/%2e%2e/secret.txt`)).text()).to.not.include("secret");
        const config: any = await (await fetch(`${s.base}/ledger.json`)).json();
        expect(createLedger(config)).to.be.instanceOf(HttpLedger);
      } finally {
        await s.close();
      }
    });
  });

  it("does not count the app's own files as requests", async () => {
    const site = join(dir, "limited-site");
    mkdirSync(join(site, "_app"), { recursive: true });
    writeFileSync(join(site, "index.html"), "app");
    writeFileSync(join(site, "_app", "x.js"), "1");
    const s = await startServer({ staticDir: site, limits: { requests: 2 } });
    try {
      for (let i = 0; i < 5; i++) expect((await fetch(`${s.base}/_app/x.js`)).status).to.equal(200);
      const api = async () => (await fetch(`${s.base}/api/ledger/me`)).status;
      expect([await api(), await api(), await api()].at(-1)).to.equal(429);
    } finally {
      await s.close();
    }
  });

  describe("storage", () => {
    it("gives simultaneous registrations distinct entries", async () => {
      const boss = server.visitor().ledger;
      const id = await boss.signUp("boss", PASSWORD);
      promote(id);
      await boss.createSeason(1, 4_000_000_000);
      await boss.createTournament(0, id);
      const people = await Promise.all(
        Array.from({ length: 8 }, async (_, i) => {
          const { ledger } = server.visitor();
          await ledger.signUp(`p-${i}`, PASSWORD);
          return ledger;
        })
      );
      // Each tries twice at once: one attempt must win, the other must be refused.
      const tries = await Promise.all(people.flatMap((p) => [outcome(p.register(0)), outcome(p.register(0))]));
      expect(tries.filter((c) => c === "ok")).to.have.length(8);
      expect(tries.filter((c) => c === "AlreadyEntered")).to.have.length(8);
      const entries = await boss.allEntries(0);
      expect(new Set(entries.map((e) => e.player)).size).to.equal(8);
      expect((await boss.tournament(0))!.confirmedCount).to.equal(8);
    });

    it("keeps its data across a restart, and in a backup", async () => {
      const path = join(dir, "sub", "ledger.db");
      const db = openDb(path);
      expect(statSync(path).mode & 0o077, "readable by others").to.equal(0);
      const w = await sqliteWorld(2, db);
      await w.superuser.createSeason(1, 4_000_000_000);
      await w.superuser.createTournament(0, (await w.director.me())!.account);
      await w.players[0].register(0);
      const before = await w.stranger.events();
      await db.backup(join(dir, "copy.db"));
      db.close();

      for (const file of [path, join(dir, "copy.db")]) {
        const again = openDb(file);
        const ledger = new SqliteLedger(again);
        expect(await ledger.events()).to.deep.equal(before);
        expect((await verifyTournament(ledger, 0)).ok).to.equal(true);
        again.close();
      }
    });

    it("refuses a database from a newer version", () => {
      const path = join(dir, "new.db");
      const db = openDb(path);
      db.pragma("user_version = 99");
      db.close();
      expect(() => openDb(path)).to.throw("newer version");
    });

    it("refuses to rewrite history, and verification notices edited results", async () => {
      const w = await sqliteWorld(3);
      await w.superuser.createSeason(1, 4_000_000_000);
      await w.superuser.createTournament(0, (await w.director.me())!.account);
      for (const p of w.players) await p.register(0);
      await w.director.startTournament(0);
      await w.director.closeLateReg(0);
      await w.director.eliminate(0, [{ entryIdx: 2, by: 0 }, { entryIdx: 1, by: 0 }]);
      await w.director.finish(0, "0x" + "0".repeat(64));
      await w.superuser.lockResults(0);
      expect((await verifyTournament(w.stranger, 0)).ok).to.equal(true);

      expect(() => w.db.exec("DELETE FROM events")).to.throw("append-only");
      expect(() => w.db.exec("UPDATE events SET at = 0")).to.throw("append-only");
      w.db.exec("UPDATE entries SET elim_pos = 3 - elim_pos WHERE elim_pos > 0"); // swap 2nd and 3rd
      const v = await verifyTournament(w.stranger, 0);
      expect(v.problems).to.have.length(2);
      await w.close();
    });

    it("stops at 65535 entries, as the contract does", async () => {
      const w = await sqliteWorld(1);
      await w.superuser.createSeason(1, 4_000_000_000);
      await w.superuser.createTournament(0, (await w.director.me())!.account);
      const id = (await w.superuser.me())!.userId; // any player but the two registering below
      w.db
        .prepare(
          `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 65533)
           INSERT INTO entries SELECT 0, i, ?, 0, 2, 0, 65535 FROM n`
        )
        .run(id);
      expect(await w.players[0].register(0)).to.equal(65534);
      expect(await outcome(w.director.register(0))).to.equal("FieldFull");
      await w.close();
    });
  });
});

describe("choosing a backend", () => {
  const contracts = {
    PlayerRegistry: "0x" + "11".repeat(20),
    TournamentManager: "0x" + "22".repeat(20),
  };

  it("follows the deployment file, and reads one without `backend` as zkSync", () => {
    const provider = hre.ethers.provider as any;
    expect(createLedger({ backend: "zksync", contracts }, { provider })).to.be.instanceOf(ContractLedger);
    expect(createLedger({ contracts }, { provider })).to.be.instanceOf(ContractLedger);
    expect(createLedger({ backend: "sqlite" })).to.be.instanceOf(HttpLedger);
    expect(() => createLedger({ contracts })).to.throw("provider");
    expect(() => createLedger({ backend: "mysql" } as any)).to.throw("unknown backend");
  });

  it("has an up-to-date copy of the contract ABIs (else: npm run abi)", async () => {
    for (const [abi, name] of [
      [abis.registryAbi, "PlayerRegistry"],
      [abis.managerAbi, "TournamentManager"],
      [abis.paymasterAbi, "TournamentPaymaster"],
    ] as const) {
      expect(abi, name).to.deep.equal((await hre.artifacts.readArtifact(name)).abi);
    }
  });
});
