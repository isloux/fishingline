import { expect } from "chai";
import * as hre from "hardhat";
import { Ledger, LedgerEvent, NO_ELIMINATOR, ZERO_HASH, userIdFor, verifyTournament } from "../../ledger";
import { World, contractWorld, outcome, sqliteWorld } from "../helpers/backends";
import { MAX_SLOTS, Rng, plan, rng } from "../helpers/tournamentPlan";

/**
 * The same calls made to the contracts and to SQLite must have the same outcome: the same
 * result or error at every step, and the same state, events and hashes at the end.
 *
 *   SEED=<n> ROUNDS=1 npx hardhat test test/backend/Parity.test.ts     replay one round
 *   ROUNDS=200 npx hardhat test test/backend/Parity.test.ts            search wider
 */
const SEED = Number(process.env.SEED ?? 20260601);
const ROUNDS = Number(process.env.ROUNDS ?? 10);
const STEPS = 150;
/** A season end far ahead of both clocks; small numbers are seasons already over. */
const FAR = 4_000_000_000;

describe("backend parity", () => {
  let worlds: [World, World];
  /** Chain addresses to user ids, the account ids of SQLite. */
  let accounts: Map<string, string>;

  before(function () {
    if (hre.network.name !== "hardhat") this.skip();
  });
  afterEach(() => Promise.all((worlds ?? []).map((w) => w.close())));

  async function open(n: number) {
    worlds = [await contractWorld(n), await sqliteWorld(n)];
    accounts = new Map();
    const [w] = worlds;
    for (const l of [w.superuser, w.director, ...w.players]) {
      const me = (await l.me())!;
      accounts.set(me.account, me.userId!);
    }
  }

  /** Replaces what legitimately differs: addresses, times and sequence numbers. */
  const neutral = (v: unknown): unknown =>
    JSON.parse(
      JSON.stringify(v, (k, x) =>
        ["at", "seq", "registeredAt"].includes(k) ? undefined : typeof x === "string" ? (accounts.get(x) ?? x) : x
      ) ?? "null"
    );

  async function both(call: (w: World) => Promise<unknown>, what: string): Promise<string> {
    const results: unknown[] = [];
    const codes: string[] = [];
    for (const w of worlds) {
      codes.push(await outcome(call(w).then((r) => results.push(neutral(r)))));
    }
    expect(codes[1], what).to.equal(codes[0]);
    expect(results[1], what).to.deep.equal(results[0]);
    expect(codes[0], what).to.not.equal("BackendError");
    return codes[0];
  }

  async function compareEverything() {
    await both((w) => w.stranger.events(), "events");
    await both((w) => w.stranger.seasonCount(), "season count");
    const seasons = await worlds[0].stranger.seasonCount();
    for (let s = 0; s < seasons; s++) await both((w) => w.stranger.season(s), `season ${s}`);
    const count = await worlds[0].stranger.tournamentCount();
    await both((w) => w.stranger.tournamentCount(), "tournament count");
    for (let t = 0; t < count; t++) {
      await both((w) => w.stranger.tournament(t), `tournament ${t}`);
      await both((w) => w.stranger.allEntries(t), `entries of ${t}`);
      await both((w) => w.stranger.computeResultsHash(t), `results hash of ${t}`);
      const verified = (w: World) => verifyTournament(w.stranger, t);
      await both(verified, `verification of ${t}`);
      const v = await verified(worlds[1]);
      expect(v.problems).to.deep.equal([]);
      for (const s of v.standings) {
        await both((w) => w.stranger.placeOf(t, s.entryIdx), `place of ${s.entryIdx} in ${t}`);
        expect(await worlds[1].stranger.placeOf(t, s.entryIdx)).to.equal(s.place);
      }
    }
  }

  describe("complete tournaments", () => {
    it(`agree on ${ROUNDS} random ones`, async function () {
      this.timeout(120_000);
      await open(MAX_SLOTS);
      const director = async (w: World) => (await w.director.me())!.account;
      await both((w) => w.superuser.createSeason(1, FAR), "season");

      for (let round = 0; round < ROUNDS; round++) {
        const p = plan(rng(SEED + round));
        const t = round;
        const ok = async (call: (w: World) => Promise<unknown>, what: string) =>
          expect(await both(call, `seed ${SEED + round}: ${what}`), what).to.equal("ok");

        await ok(async (w) => w.superuser.createTournament(0, await director(w)), "create");
        for (const op of p.ops) {
          await ok((w) => {
            switch (op.k) {
              case "register": return w.players[op.slot].register(t);
              case "withdraw": return w.players[op.slot].withdraw(t);
              case "start": return w.director.startTournament(t);
              case "noshow": return w.director.markNoShow(t, [op.idx]);
              case "close": return w.director.closeLateReg(t);
              case "bust": return w.director.eliminate(t, [{ entryIdx: op.idx, by: op.by }]);
            }
          }, op.k);
        }
        await ok((w) => w.director.finish(t, ZERO_HASH), "finish");
        await ok((w) => w.superuser.lockResults(t), "lock");
        await ok((w) => w.superuser.amend(t, ZERO_HASH, "correction"), "amend");
      }
      await compareEverything();
    });
  });

  it("agree on the rules random calls seldom reach", async () => {
    await open(4);
    const director = async (w: World) => (await w.director.me())!.account;
    const same = async (call: (w: World) => Promise<unknown>, code = "ok") =>
      expect(await both(call, code)).to.equal(code);
    const out = (entryIdx: number, by: number) => (w: World) => w.director.eliminate(0, [{ entryIdx, by }]);

    await same((w) => w.superuser.createSeason(1, FAR));
    await same((w) => w.superuser.createSeason(1, 2)); // already over
    await same(async (w) => w.superuser.createTournament(1, await director(w)), "SeasonEnded");
    await same(async (w) => w.superuser.createTournament(0, await director(w)));
    for (let i = 0; i < 4; i++) await same((w) => w.players[i].register(0));

    await same((w) => w.players[3].withdraw(0));
    await same((w) => w.players[3].withdraw(0), "NoActiveEntry");
    await same((w) => w.players[3].register(0));
    await same((w) => w.director.startTournament(0));
    await same(out(3, 2));
    await same((w) => w.director.markNoShow(0, [2]), "HasKnockouts");
    await same(out(1, 2));
    await same((w) => w.director.undoElimination(0));
    await same((w) => w.director.markNoShow(0, [2]), "HasKnockouts"); // one credit is left
    await same((w) => w.director.undoElimination(0));
    await same((w) => w.director.markNoShow(0, [2]));
    await same((w) => w.players[2].register(0));
    await same((w) => w.director.cancelTournament(0, "venue closed"));
    await compareEverything();
  });

  describe("arbitrary calls", () => {
    const PLAYERS = 6;
    const seen = new Map<string, number>();

    /** Any call by anyone, with arguments that are sometimes right. */
    function randomCall(r: Rng): [string, (w: World) => Promise<unknown>] {
      const who = r.int(0, PLAYERS + 2);
      const actor = (w: World): Ledger => [w.superuser, w.director, w.stranger, ...w.players][who];
      // The right role half the time, or almost everything would be refused at the door.
      const by = (role: (w: World) => Ledger) => (r.next() < 0.85 ? role : actor);
      const boss = by((w) => w.superuser);
      const dir = by((w) => w.director);
      const slot = r.int(0, PLAYERS - 1);
      const player = by((w) => w.players[slot]);
      const t = r.next() < 0.95 ? r.int(0, 2) : 9;
      const idx = () => (r.next() < 0.95 ? r.int(0, 5) : 99);
      const bust = () => ({ entryIdx: idx(), by: r.next() < 0.3 ? NO_ELIMINATOR : idx() });
      const list = <X>(x: () => X) => Array.from({ length: r.pick([0, 1, 1, 1, 1, 1, 2, 3]) }, x);
      const account = async (w: World) => (await (r2 < 0.9 ? w.director : w.players[slot]).me())!.account;
      const r2 = r.next();
      const nobody = r.next() < 0.1;
      const id = r.next() < 0.9 ? userIdFor(`player${slot}`) : ZERO_HASH;

      const calls: [number, string, (w: World) => Promise<unknown>][] = [
        [25, "register", (w) => player(w).register(t)],
        [5, "withdraw", (w) => player(w).withdraw(t)],
        [6, "startTournament", (w) => dir(w).startTournament(t)],
        [4, "closeLateReg", (w) => dir(w).closeLateReg(t)],
        [10, "markNoShow", ((l) => (w: World) => dir(w).markNoShow(t, l))(list(idx))],
        [40, "eliminate", ((l) => (w: World) => dir(w).eliminate(t, l))(list(bust))],
        [12, "finish", (w) => dir(w).finish(t, ZERO_HASH)],
        [10, "lockResults", (w) => boss(w).lockResults(t)],
        [3, "amend", (w) => boss(w).amend(t, ZERO_HASH, "why")],
        [1, "cancelTournament", (w) => actor(w).cancelTournament(t, "why")],
        [2, "createSeason", ((end) => (w: World) => boss(w).createSeason(5, end))(r.pick([4, 5, 6, FAR, FAR]))],
        [12, "undoElimination", (w) => dir(w).undoElimination(t)],
        [2, "closeSeason", ((s) => (w: World) => boss(w).closeSeason(s))(r.int(0, 4))],
        [6, "createTournament", ((s) => async (w: World) =>
          boss(w).createTournament(s, nobody ? "" : await account(w)))(r.int(0, 3))],
        [2, "setDirector", async (w) => boss(w).setDirector(t, nobody ? "" : await account(w))],
        [3, "setActive", ((on) => (w: World) => boss(w).setActive(id, on))(r.next() < 0.7)],
        [2, "activeEntryOf", (w) => w.stranger.activeEntryOf(t, id)],
      ];
      let pick = r.next() * calls.reduce((sum, [weight]) => sum + weight, 0);
      const [, name, call] = calls.find(([weight]) => (pick -= weight) < 0)!;
      return [name, call];
    }

    for (let round = 0; round < ROUNDS; round++) {
      const seed = SEED + 10_000 + round;
      it(`agree on ${STEPS} random ones (seed ${seed})`, async function () {
        this.timeout(60_000);
        const r = rng(seed);
        await open(PLAYERS);
        const dirId = async (w: World) => (await w.director.me())!.account;
        await both((w) => w.superuser.createSeason(1, FAR), "season");
        await both(async (w) => w.superuser.createTournament(0, await dirId(w)), "tournament");
        for (let i = 0; i < STEPS; i++) {
          const [name, call] = randomCall(r);
          const code = await both(call, `seed ${seed}, step ${i}: ${name}`);
          seen.set(`${name}: ${code}`, (seen.get(`${name}: ${code}`) ?? 0) + 1);
        }
        await compareEverything();
      });
    }

    it("reached every rule worth comparing", function () {
      if (ROUNDS < 10) this.skip(); // too few steps to expect it
      const codes = new Set([...seen.keys()].map((k) => k.split(": ")[1]));
      // Not reachable here: FieldFull, and the two that need an unusual argument type.
      expect([...codes]).to.include.members([
        "ok", "AlreadyEntered", "BadEliminator", "BadEntryIndex", "BadSchedule", "EmptyBatch", "EntryNotActive",
        "LateRegHasClosed", "LateRegStillOpen", "NoActiveEntry", "NotDirector", "NotFinished",
        "NotRegisteredPlayer", "OwnableUnauthorizedAccount", "PlayerInactive", "SeasonClosedError",
        "SelfElimination", "NothingToUndo", "UnknownPlayer", "UnknownSeason", "UnknownTournament", "WouldLeaveNoSurvivor", "WrongStatus",
      ]);
      // The rest is covered by the complete and scripted tournaments above.
      for (const m of ["markNoShow", "eliminate", "closeLateReg", "undoElimination"]) {
        expect(seen.has(`${m}: ok`), `${m} never succeeded`).to.equal(true);
      }
    });
  });
});
