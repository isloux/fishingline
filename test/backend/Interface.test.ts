import { expect } from "chai";
import * as hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import {
  EntryStatus,
  LEDGER_EVENTS,
  Ledger,
  NO_ELIMINATOR,
  TournamentStatus,
  ZERO_HASH,
  resultsHash,
  submitOrder,
  userIdFor,
  verifyTournament,
} from "../../ledger";
import { World, contractWorld, httpWorld, outcome, sqliteWorld } from "../helpers/backends";

const ko = (entryIdx: number, by = NO_ELIMINATOR) => ({ entryIdx, by });
const ROOT = "0x" + "ab".repeat(32);
const FAR = 4_000_000_000; // ahead of both the chain's clock and the server's

/** One specification, run against every way of reaching a ledger. */
for (const [name, open] of [
  ["ContractLedger", contractWorld],
  ["SqliteLedger", sqliteWorld],
  ["HttpLedger", httpWorld],
] as [string, (n: number) => Promise<World>][]) {
  describe(`Ledger interface: ${name}`, () => {
    let w: World;
    let directorId: string;

    before(function () {
      if (hre.network.name !== "hardhat") this.skip();
    });
    beforeEach(async () => {
      w = await open(4);
      directorId = (await w.director.me())!.account;
      expect(await w.superuser.createSeason(1000, FAR)).to.equal(0);
      expect(await w.superuser.createTournament(0, directorId)).to.equal(0);
    });
    afterEach(() => w?.close());

    const field = async (n: number) => {
      for (let i = 0; i < n; i++) expect(await w.players[i].register(0)).to.equal(i);
    };

    it("knows who is signed in", async () => {
      const me = await w.players[0].me();
      expect(me!.userId).to.equal(userIdFor("PLAYER0")); // case-insensitive
      expect(me!.isSuperuser).to.equal(false);
      expect((await w.superuser.me())!.isSuperuser).to.equal(true);
      expect((await w.stranger.me())?.userId ?? null).to.equal(null);

      const p = await w.stranger.playerOf(me!.userId!);
      expect(p).to.include({ displayName: "player0", account: me!.account, active: true });
      expect(await w.stranger.playerOf(ZERO_HASH)).to.equal(null);
    });

    it("runs a tournament from registration to a verified, locked result", async () => {
      await field(4);
      await w.players[3].withdraw(0);
      expect(await w.players[3].register(0)).to.equal(3); // back to the same entry
      await w.director.startTournament(0);
      await w.director.markNoShow(0, [3]);
      await w.director.closeLateReg(0);
      await w.director.eliminate(0, [ko(2, 0), ko(0, 1)]);
      expect(await w.stranger.placeOf(0, 1)).to.equal(0); // undecided
      await w.director.finish(0, ROOT);
      await w.superuser.lockResults(0);

      const tn = (await w.stranger.tournament(0))!;
      expect(tn).to.include({
        id: 0,
        seasonId: 0,
        confirmedCount: 3,
        eliminatedCount: 2,
        status: TournamentStatus.Locked,
        lateRegOpen: false,
        director: directorId,
        logRoot: ROOT,
      });
      expect(tn.resultsHash).to.equal(resultsHash(0, 3, tn.orderHash));
      expect(await w.stranger.computeResultsHash(0)).to.equal(tn.resultsHash);

      const entries = await w.stranger.allEntries(0);
      expect(entries.map((e) => e.status)).to.deep.equal([
        EntryStatus.Eliminated,
        EntryStatus.Registered,
        EntryStatus.Eliminated,
        EntryStatus.NoShow,
      ]);
      const v = await verifyTournament(w.stranger, 0);
      expect(v.problems).to.deep.equal([]);
      expect(v.standings.map((s) => s.place)).to.deep.equal([2, 1, 3, 0]);
      for (const s of v.standings) expect(await w.stranger.placeOf(0, s.entryIdx)).to.equal(s.place);
    });

    it("refuses each role what belongs to another", async () => {
      await field(3);
      expect(await outcome(w.players[0].startTournament(0))).to.equal("NotDirector");
      expect(await outcome(w.superuser.startTournament(0))).to.equal("NotDirector");
      expect(await outcome(w.director.createSeason(1, 2))).to.equal("OwnableUnauthorizedAccount");
      expect(await outcome(w.director.lockResults(0))).to.equal("OwnableUnauthorizedAccount");
      expect(await outcome(w.players[0].cancelTournament(0, "no"))).to.equal("NotDirector");
      expect(await outcome(w.stranger.register(0))).to.be.oneOf(["NotRegisteredPlayer", "NotAuthenticated"]);
    });

    it("allows no re-entry after a bust, and no early close", async () => {
      await field(3);
      expect(await outcome(w.players[0].register(0))).to.equal("AlreadyEntered");
      expect(await outcome(w.director.closeLateReg(0))).to.equal("WrongStatus");
      await w.director.startTournament(0);
      await w.director.eliminate(0, [ko(1)]);
      expect(await outcome(w.players[1].register(0))).to.equal("AlreadyEntered");
      const id = (await w.players[1].me())!.userId!;
      expect(await w.stranger.activeEntryOf(0, id)).to.equal(null);
    });

    it("applies a batch whole or not at all", async () => {
      await field(3);
      await w.director.startTournament(0);
      expect(await outcome(w.director.eliminate(0, [ko(2), ko(2)]))).to.equal("EntryNotActive");
      expect((await w.stranger.tournament(0))!.eliminatedCount).to.equal(0);
      expect(await w.stranger.events({ tournamentId: 0, names: ["Eliminated"] })).to.deep.equal([]);
    });

    it("undoes busts, latest first, until the result is finished", async () => {
      await field(3);
      await w.director.startTournament(0);
      await w.director.closeLateReg(0);
      expect(await outcome(w.director.undoElimination(0))).to.equal("NothingToUndo");
      await submitOrder(w.director, 0, [ko(2, 0), ko(1, 0)]);
      expect(await outcome(w.players[0].undoElimination(0))).to.equal("NotDirector");
      await w.director.undoElimination(0);
      await w.director.undoElimination(0);
      expect((await w.stranger.tournament(0))!.orderHash).to.equal(ZERO_HASH);

      await submitOrder(w.director, 0, [ko(1, 2), ko(2, 0)]); // the corrected order
      await w.director.finish(0, ROOT);
      expect(await outcome(w.director.undoElimination(0))).to.equal("WrongStatus");
      const v = await verifyTournament(w.stranger, 0);
      expect(v.problems).to.deep.equal([]);
      expect(v.standings.map((s) => s.place)).to.deep.equal([1, 3, 2]);
    });

    it("lets a director cancel, and keeps the reason", async () => {
      await w.director.cancelTournament(0, "venue closed");
      const [e] = await w.stranger.events({ names: ["TournamentCancelled"] });
      expect(e.args).to.deep.equal({ tournamentId: 0, reason: "venue closed" });
    });

    it("deactivates a player", async () => {
      const id = (await w.players[0].me())!.userId!;
      await w.superuser.setActive(id, false);
      expect(await outcome(w.players[0].register(0))).to.equal("PlayerInactive");
      await w.superuser.setActive(id, true);
      expect(await outcome(w.players[0].register(0))).to.equal("ok");
    });

    it("changes director and closes seasons", async () => {
      const next = (await w.players[0].me())!.account;
      await w.superuser.setDirector(0, next);
      expect(await outcome(w.director.startTournament(0))).to.equal("NotDirector");
      await w.players[0].startTournament(0);
      await w.superuser.closeSeason(0);
      expect((await w.stranger.season(0))!).to.deep.equal({
        id: 0, startsAt: 1000, endsAt: FAR, tournamentCount: 1, open: false,
      });
      expect(await outcome(w.superuser.createTournament(0, next))).to.equal("SeasonClosedError");
    });

    it("filters events by tournament, player, name and position", async () => {
      await w.superuser.createTournament(0, directorId);
      await field(2);
      await w.players[0].register(1);
      const player = (await w.players[0].me())!.userId!;

      const mine = await w.stranger.events({ player });
      expect(mine.map((e) => [e.name, e.args.tournamentId])).to.deep.equal([["Registered", 0], ["Registered", 1]]);
      expect(await w.stranger.events({ player, afterSeq: mine[0].seq })).to.deep.equal([mine[1]]);
      const first = await w.stranger.events({ tournamentId: 0 });
      expect(first.map((e) => e.name)).to.deep.equal(["TournamentCreated", "Registered", "Registered"]);
      expect(await w.stranger.events({ tournamentId: 0, names: ["SeasonCreated"] })).to.deep.equal([]);

      const all = await w.stranger.events();
      expect(all.map((e) => e.seq)).to.deep.equal(all.map((e) => e.seq).sort((a, b) => a - b));
      // Seconds, by the backend's own clock: other suites move the test chain's forward.
      const clocks = [Date.now() / 1000, await time.latest()];
      expect(Math.min(...clocks.map((c) => Math.abs(all[0].at - c)))).to.be.lessThan(3600);
      for (const e of all) expect(LEDGER_EVENTS).to.include(e.name);
    });

    it("answers for unknown ids, and refuses malformed arguments, the same way", async () => {
      const s = w.stranger;
      expect(await s.tournament(9)).to.equal(null);
      expect(await s.season(9)).to.equal(null);
      expect(await s.allEntries(9)).to.deep.equal([]);
      expect(await outcome(s.placeOf(9, 0))).to.equal("UnknownTournament");
      expect(await outcome(s.placeOf(0, 9))).to.equal("BadEntryIndex");
      expect(await outcome(s.computeResultsHash(9))).to.equal("UnknownTournament");
      for (const bad of [-1, 1.5, 2 ** 32, "0", null] as any[]) {
        expect(await outcome(s.tournament(bad)), String(bad)).to.equal("InvalidArgument");
      }
      expect(await outcome(w.director.finish(0, "0x12"))).to.equal("InvalidArgument");
      expect(await outcome(w.director.cancelTournament(0, "x".repeat(501)))).to.equal("InvalidArgument");
      expect(await outcome(w.director.eliminate(0, [{ entryIdx: 1 }] as any))).to.equal("InvalidArgument");
      const tooMany = Array.from({ length: w.director.maxBatch + 1 }, (_, i) => ko(i));
      expect(await outcome(w.director.eliminate(0, tooMany))).to.equal("BatchTooLarge");
    });

    it("submits a long order in parts, and resumes after an interruption", async () => {
      await field(4);
      await w.director.startTournament(0);
      const order = [ko(3, 0), ko(2, 0), ko(1, 0)];
      const small = Object.create(w.director, { maxBatch: { value: 1 } }) as Ledger;
      await small.eliminate(0, order.slice(0, 1)); // the connection dropped after this one

      await submitOrder(small, 0, order);
      await submitOrder(small, 0, order); // repeating is harmless
      expect((await w.stranger.tournament(0))!.eliminatedCount).to.equal(3);
      expect(await outcome(submitOrder(small, 0, [ko(2, 0), ko(3, 0)]))).to.equal("OrderMismatch");
    });
  });
}
