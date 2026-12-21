import { expect } from "chai";
import { ethers } from "hardhat";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import Database from "better-sqlite3";
import { ContractLedger, Ledger, NO_ELIMINATOR, TournamentStatus, ZERO_HASH, toSteps, verifyTournament } from "../ledger";
import { checkHistory, exportHistory, importHistory } from "../scripts/lib/history";
import { openDb } from "../server/db";
import { backup, swap } from "../server/swap";
import { sqliteWorld } from "./helpers/backends";

const FAR = 4_000_000_000;

/** A withdrawal and return, a no-show, an undo; then 1 out by 0, 2 out by nobody: 0 wins. */
async function play(superuser: Ledger, director: Ledger, players: Ledger[]) {
  await superuser.createSeason(1, FAR);
  const t = await superuser.createTournament(0, (await director.me())!.account);
  for (const p of players) await p.register(t);
  await players[2].withdraw(t);
  await players[2].register(t);
  await director.startTournament(t);
  await director.markNoShow(t, [3]);
  await director.eliminate(t, [{ entryIdx: 2, by: 0 }]);
  await director.undoElimination(t);
  await director.closeLateReg(t);
  await director.eliminate(t, [
    { entryIdx: 1, by: 0 },
    { entryIdx: 2, by: NO_ELIMINATOR },
  ]);
  await director.finish(t, ZERO_HASH);
  await superuser.lockResults(t);
}
const places = async (l: Ledger) => Promise.all([0, 1, 2, 3].map((i) => l.placeOf(0, i)));

describe("replacing the TournamentManager", () => {
  async function deployed() {
    const s = await ethers.getSigners();
    const registry = await (await ethers.getContractFactory("PlayerRegistry")).deploy(s[0].address);
    const make = async () =>
      (await ethers.getContractFactory("TournamentManager")).deploy(s[0].address, await registry.getAddress());
    const manager = await make();
    const where = {
      provider: ethers.provider as any,
      registry: await registry.getAddress(),
      manager: await manager.getAddress(),
      fromBlock: await ethers.provider.getBlockNumber(),
    };
    const as = (i: number, m = where.manager) => new ContractLedger({ ...where, manager: m, signer: s[i] as any });
    for (let i = 0; i < 6; i++) await as(i).claimUsername(`person${i}`);
    await play(as(0), as(1), [2, 3, 4, 5].map((i) => as(i)));
    return { s, make, manager, where, as };
  }

  it("copies a history unchanged, original times included", async () => {
    const { s, make, where, as } = await deployed();
    const file = await exportHistory(where, "test");
    expect(await checkHistory(where, file)).to.deep.equal([]);

    await ethers.provider.send("evm_increaseTime", [90 * 86_400]);
    const next = await (await make()).getAddress();
    await importHistory(where, file, next, s[0]);

    const [a, b] = [as(0), as(0, next)];
    expect(toSteps(await b.events({ tournamentId: 0 }))).to.deep.equal(toSteps(await a.events({ tournamentId: 0 })));
    expect(await b.tournament(0)).to.deep.equal(await a.tournament(0));
    expect(await b.allEntries(0)).to.deep.equal(await a.allEntries(0));
    expect(await b.season(0)).to.deep.equal(await a.season(0));

    // Live again, with today's time.
    const t = await b.createTournament(0, s[1].address);
    const [created] = await b.events({ names: ["TournamentCreated"], tournamentId: t });
    expect(created.at).to.equal((await ethers.provider.getBlock("latest"))!.timestamp);
  });

  it("applies a correction, and refuses one that breaks the rules", async () => {
    const { s, make, where, as } = await deployed();
    const file = await exportHistory(where, "test");
    const busts = file.steps.flatMap((x, i) => (x.action === "Eliminate" ? [i] : [])).slice(-2);
    const [x, y] = busts.map((i) => file.steps[i]) as any[];
    [x.entryIdx, y.entryIdx] = [y.entryIdx, x.entryIdx];
    expect(await checkHistory(where, file)).to.have.length(4);

    const next = await (await make()).getAddress();
    await importHistory(where, file, next, s[0]);
    expect(await places(as(0))).to.deep.equal([1, 3, 2, 0]);
    expect(await places(as(0, next))).to.deep.equal([1, 2, 3, 0]);
    expect((await verifyTournament(as(0, next), 0)).ok).to.equal(true);

    y.entryIdx = x.entryIdx; // out twice
    let error = "";
    await importHistory(where, file, await (await make()).getAddress(), s[0]).catch((e) => (error = e.message));
    expect(error).to.match(/step \d+ is not possible: EntryNotActive/);
  });

  it("refuses a stale file", async () => {
    const { where, as } = await deployed();
    const file = await exportHistory(where, "test");
    await as(0).closeSeason(0);
    let error = "";
    await checkHistory(where, file).catch((e) => (error = e.message));
    expect(error).to.contain("recorded since this export");
  });

  it("imports only into an empty contract, once, by its owner, and not while in use", async () => {
    const { s, make, manager, where } = await deployed();
    const no = (p: Promise<unknown>, name: string) => expect(p).to.be.revertedWithCustomError(manager, name);
    await no(manager.beginImport(s[9].address), "NotEmpty");
    await no(manager.replay(0, []), "NotImporting");

    const m = await make();
    await no(m.connect(s[1]).beginImport(where.manager), "OwnableUnauthorizedAccount");
    await no(m.beginImport(ethers.ZeroAddress), "BadPrevious");
    await m.beginImport(where.manager);
    await no(m.connect(s[1]).replay(0, []), "OwnableUnauthorizedAccount");
    await no(m.replay(1, []), "WrongStep");
    const season = { action: 0, id: 0, data: ethers.AbiCoder.defaultAbiCoder().encode(["uint64", "uint64"], [1, FAR]) };
    await no(m.replay(0, [{ at: FAR, ...season }]), "BadSchedule"); // the future
    await no(m.replay(0, [{ at: 10, ...season }, { at: 9, ...season }]), "BadSchedule");
    await m.replay(0, [{ at: 10, ...season }]);
    await no(m.replay(0, [{ at: 10, ...season }]), "WrongStep");
    for (const call of [
      m.createSeason(1, 2),
      m.closeSeason(0),
      m.createTournament(0, s[1].address),
      m.setDirector(0, s[1].address),
      m.lockResults(0),
      m.cancelTournament(0, ""),
      m.connect(s[2]).register(0),
      m.connect(s[2]).withdraw(0),
      m.connect(s[1]).startTournament(0),
    ]) {
      await no(call, "Importing");
    }
    await m.sealImport();
    await no(m.replay(1, []), "NotImporting");
    await no(m.beginImport(where.manager), "NotEmpty");
    await m.createSeason(1, 2);
  });
});

describe("swapping an edited SQLite database", () => {
  let dir: string;
  let n = 0;
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "ledger-swap-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function played() {
    const live = join(dir, `live${n++}.db`);
    const w = await sqliteWorld(4, openDb(live));
    await play(w.superuser, w.director, w.players);
    // The admin command is another process: here, another connection.
    const admin = openDb(live);
    const file = join(dir, "edit.db");
    await backup(admin, file, true);
    const edit = (sql: string) => {
      const d = new Database(file);
      d.exec(sql);
      d.close();
    };
    return { w, admin, file, edit, close: () => (admin.close(), w.close()) };
  }
  const swapEntries = `
    UPDATE events SET args = json_set(args, '$.entryIdx', 3 - json_extract(args, '$.entryIdx'))
    WHERE seq IN (SELECT seq FROM events WHERE name = 'Eliminated' ORDER BY seq DESC LIMIT 2)`;
  const refused = async (p: Promise<unknown>) => p.then(() => "accepted", (e) => e.message as string);

  it("changes nothing when nothing was edited", async () => {
    const { w, admin, file, close } = await played();
    const before = [await w.superuser.tournament(0), await w.superuser.allEntries(0)];
    const r = await swap(admin, file, { apply: true });
    expect(r.changes).to.deep.equal([]);
    expect([await w.superuser.tournament(0), await w.superuser.allEntries(0)]).to.deep.equal(before);
    await close();
  });

  it("previews, then swaps a correction in under a running server", async () => {
    const { w, admin, file, edit, close } = await played();
    edit(swapEntries);
    expect((await swap(admin, file)).changes).to.have.length(4);
    expect(await places(w.superuser)).to.deep.equal([1, 3, 2, 0]);

    await swap(admin, file, { apply: true });
    expect(await places(w.superuser)).to.deep.equal([1, 2, 3, 0]);
    expect((await verifyTournament(w.superuser, 0)).ok).to.equal(true);
    // Rights survive, play goes on, and history is protected again.
    expect(await w.superuser.createTournament(0, (await w.director.me())!.account)).to.equal(1);
    expect(() => admin.exec("DELETE FROM events")).to.throw("append-only");
    await close();
  });

  it("keeps new sign-ups, but refuses to lose newer tournament events", async () => {
    const { w, admin, file, close } = await played();
    admin.exec("INSERT INTO players (user_id, display_name, registered_at, password_hash) VALUES ('0xabc','late',1,'x')");
    admin.exec(`INSERT INTO events (at, name, args) VALUES (1, 'PlayerRegistered', '{"userId":"0xabc"}')`);
    await swap(admin, file, { apply: true });
    expect(await w.superuser.events({ names: ["PlayerRegistered"] })).to.have.length(7);

    const again = join(dir, "again.db");
    await backup(admin, again, true);
    await w.superuser.closeSeason(0);
    expect(await refused(swap(admin, again, { apply: true }))).to.contain("recorded since this backup");
    await swap(admin, again, { apply: true, discardNewer: true });
    expect((await w.superuser.season(0))!.open).to.equal(true);
    await close();
  });

  it("refuses an impossible history, or edits outside the events, and leaves everything", async () => {
    const { w, admin, file, edit, close } = await played();
    const before = await w.superuser.events();
    edit("UPDATE entries SET elim_pos = 5 WHERE entry_idx = 1");
    expect(await refused(swap(admin, file, { apply: true }))).to.contain("edit the events table");
    edit("UPDATE events SET args = json_set(args, '$.entryIdx', 1) WHERE name = 'Eliminated'");
    expect(await refused(swap(admin, file, { apply: true }))).to.contain("is not possible");
    expect(await w.superuser.events()).to.deep.equal(before);
    expect((await w.superuser.tournament(0))!.status).to.equal(TournamentStatus.Locked);
    await close();
  });

  it("puts an added event where its time belongs", async () => {
    const { w, admin, file, edit, close } = await played();
    edit(`UPDATE events SET at = 1000 + seq * 10;
          UPDATE events SET args = json_set(args, '$.reason', 'x') WHERE 0;
          INSERT INTO events (at, name, args)
            SELECT at + 1, 'DirectorChanged', json_object('tournamentId', 0, 'director', (SELECT user_id FROM players WHERE display_name = 'player0'))
            FROM events WHERE name = 'TournamentCreated'`);
    await swap(admin, file, { apply: true });
    const names = (await w.superuser.events({ tournamentId: 0 })).map((e) => e.name);
    expect(names.slice(0, 2)).to.deep.equal(["TournamentCreated", "DirectorChanged"]);
    await close();
  });
});
