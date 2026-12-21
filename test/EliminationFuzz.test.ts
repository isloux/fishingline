import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PlayerRegistry, TournamentManager } from "../typechain-types";
import { foldOrder, resultsHash } from "../ledger/hash";
import { NO_ELIMINATOR } from "../ledger/types";
import { MAX_SLOTS, Op, Rng, plan, rng } from "./helpers/tournamentPlan";

/**
 * Randomised tournaments checked against an independent model.
 *
 * Each round builds a random but legal tournament: a field with withdrawals, late
 * registrations and no-shows interleaved with busts (single and simultaneous, with and
 * without a credited knockout). A plain TypeScript model tracks what should be true;
 * the contract must agree on every one of these:
 *
 *   - places of the players who played form exactly 1..confirmedCount, and match the model
 *   - withdrawn and no-show entries have place 0
 *   - the running order hash equals a fold of the model's bust order, and the
 *     frontend's reconstruction from Eliminated events lands on the same value
 *   - how busts are batched into transactions does not change the result
 *
 * A second block feeds illegal busts and checks they revert and leave state untouched.
 *
 * Reproduce a failure with the seed in the test title:  SEED=<n> ROUNDS=1 npx hardhat test ...
 * Widen the search:  ROUNDS=300 npx hardhat test test/EliminationFuzz.test.ts
 */
const SEED = Number(process.env.SEED ?? 20260101);
const ROUNDS = Number(process.env.ROUNDS ?? 25);

const DAY = 24 * 60 * 60;
const name32 = (s: string) => ethers.encodeBytes32String(s);

// ------------------------------------------------------------------ harness

describe("elimination fuzz", () => {
  let registry: PlayerRegistry;
  let manager: TournamentManager;
  let superuser: HardhatEthersSigner;
  let director: HardhatEthersSigner;
  let players: HardhatEthersSigner[];

  before(async () => {
    const signers = await ethers.getSigners();
    [superuser, director] = signers;
    players = signers.slice(2, 2 + MAX_SLOTS);

    registry = await (await ethers.getContractFactory("PlayerRegistry")).deploy(superuser.address);
    manager = await (
      await ethers.getContractFactory("TournamentManager")
    ).deploy(superuser.address, await registry.getAddress());

    const now = await time.latest();
    await manager.createSeason(now, now + 365 * DAY);
    for (let i = 0; i < MAX_SLOTS; i++) {
      await registry.connect(players[i]).claimUsername(name32(`fuzz${i}`));
    }
  });

  async function newTournament(): Promise<number> {
    const t = Number(await manager.tournamentCount());
    await manager.createTournament(0, director.address);
    return t;
  }

  /**
   * Plays `ops` on tournament t. Consecutive busts are grouped, and `split` decides how a
   * group is cut into transactions: one call per bust, or random-sized batches.
   */
  async function play(t: number, ops: Op[], split: (n: number) => number[]) {
    const m = manager.connect(director);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      switch (op.k) {
        case "register":
          await manager.connect(players[op.slot]).register(t);
          break;
        case "withdraw":
          await manager.connect(players[op.slot]).withdraw(t);
          break;
        case "start":
          await m.startTournament(t);
          break;
        case "noshow":
          await m.markNoShow(t, [op.idx]);
          break;
        case "close":
          await m.closeLateReg(t);
          break;
        case "bust": {
          const group: { entryIdx: number; by: number }[] = [];
          while (i < ops.length && ops[i].k === "bust") {
            const b = ops[i] as Extract<Op, { k: "bust" }>;
            group.push({ entryIdx: b.idx, by: b.by });
            i++;
          }
          i--; // the loop increment moves past the last bust
          let at = 0;
          for (const size of split(group.length)) {
            await m.eliminate(t, group.slice(at, at + size));
            at += size;
          }
          break;
        }
      }
    }
  }

  const singles = (n: number) => Array(n).fill(1);
  const randomBatches = (r: Rng) => (n: number) => {
    const sizes: number[] = [];
    for (let left = n; left > 0; ) {
      const s = r.int(1, left);
      sizes.push(s);
      left -= s;
    }
    return sizes;
  };

  /** What the frontend does: replay Eliminated events in chain order. */
  async function replay(t: number) {
    const logs = await manager.queryFilter(manager.filters.Eliminated(t));
    return logs
      .sort((a, b) => (a.blockNumber === b.blockNumber ? a.index - b.index : a.blockNumber - b.blockNumber))
      .map((l) => ({
        entryIdx: Number(l.args.entryIdx),
        by: Number(l.args.eliminatedBy),
        pos: Number(l.args.elimPos),
      }));
  }

  // ----------------------------------------------------------- valid play

  describe("legal tournaments", () => {
    for (let round = 0; round < ROUNDS; round++) {
      const seed = SEED + round;

      it(`round ${round} (seed ${seed})`, async () => {
        const r = rng(seed);
        const p = plan(r);

        const a = await newTournament(); // random batching
        const b = await newTournament(); // one bust per transaction
        await play(a, p.ops, randomBatches(r));
        await play(b, p.ops, singles);

        const logRoot = ethers.hexlify(ethers.randomBytes(32));
        for (const t of [a, b]) {
          await manager.connect(director).finish(t, logRoot);
          await manager.lockResults(t);
        }

        // --- the field matches the model
        const playedCount = p.entries.filter((e) => e.st === "reg" || e.st === "out").length;
        const tnA = await manager.tournaments(a);
        expect(Number(tnA.confirmedCount), "confirmedCount").to.equal(playedCount);
        expect(Number(tnA.eliminatedCount), "eliminatedCount").to.equal(p.order.length);
        expect(await manager.entryCount(a), "entryCount").to.equal(p.entries.length);

        // --- places
        const places: number[] = [];
        for (let i = 0; i < p.entries.length; i++) {
          const e = p.entries[i];
          const expected = e.st === "reg" ? 1 : e.st === "out" ? playedCount - (e.pos! - 1) : 0;
          const got = Number(await manager.placeOf(a, i));
          expect(got, `place of entry ${i} (${e.st})`).to.equal(expected);
          expect(Number(await manager.placeOf(b, i)), `place of entry ${i} in the singles run`).to.equal(expected);
          if (e.st === "reg" || e.st === "out") places.push(got);

          const credited = e.st === "out" ? e.by! : NO_ELIMINATOR;
          expect(Number(await manager.eliminatorOf(a, i)), `eliminator of entry ${i}`).to.equal(credited);
        }
        expect(places.sort((x, y) => x - y), "places are exactly 1..confirmedCount").to.deep.equal(
          Array.from({ length: playedCount }, (_, i) => i + 1)
        );

        // --- the order hash, three ways: model, events, and the other batching
        const modelHash = foldOrder(p.order);
        expect(tnA.orderHash, "orderHash vs model").to.equal(modelHash);
        expect((await manager.tournaments(b)).orderHash, "batching changed the hash").to.equal(modelHash);

        const events = await replay(a);
        expect(events.map(({ entryIdx, by }) => ({ entryIdx, by })), "event order").to.deep.equal(p.order);
        expect(events.map((e) => e.pos), "emitted positions").to.deep.equal(p.order.map((_, i) => i + 1));
        expect(foldOrder(events), "orderHash from replayed events").to.equal(modelHash);

        // --- the committed result
        const expectedResult = resultsHash(a, playedCount, modelHash);
        expect(await manager.computeResultsHash(a), "resultsHash").to.equal(expectedResult);
      });
    }
  });

  // --------------------------------------------------------- illegal busts

  describe("illegal busts", () => {
    const REVERTS = Math.max(1, Math.floor(ROUNDS / 2));

    for (let round = 0; round < REVERTS; round++) {
      const seed = SEED + 10_000 + round;

      it(`revert round ${round} (seed ${seed})`, async () => {
        const r = rng(seed);
        const t = await newTournament();
        const m = manager.connect(director);

        // A mid-game state: some withdrawn, one no-show, a few already out, late reg open.
        const n = r.int(5, 10);
        for (let i = 0; i < n; i++) await manager.connect(players[i]).register(t);
        await manager.connect(players[n - 1]).withdraw(t); // entry n-1 withdrew
        await m.startTournament(t);
        await m.markNoShow(t, [n - 2]); // entry n-2 never showed
        const live = n - 2; // entries 0..live-1 are standing
        const outCount = r.int(0, live - 2);
        const out: number[] = [];
        for (let i = 0; i < outCount; i++) {
          await m.eliminate(t, [{ entryIdx: live - 1 - i, by: NO_ELIMINATOR }]);
          out.push(live - 1 - i);
        }
        const standing = Array.from({ length: live - outCount }, (_, i) => i);

        const snapshot = async () => {
          const tn = await manager.tournaments(t);
          return { hash: tn.orderHash, elim: Number(tn.eliminatedCount), conf: Number(tn.confirmedCount) };
        };
        const before = await snapshot();
        const refuse = async (busts: { entryIdx: number; by: number }[], err: string) => {
          await expect(m.eliminate(t, busts), err).to.be.revertedWithCustomError(manager, err);
          expect(await snapshot(), `state changed after a ${err} revert`).to.deep.equal(before);
        };

        const victim = r.pick(standing);
        const other = standing.find((i) => i !== victim)!;

        if (out.length) await refuse([{ entryIdx: r.pick(out), by: NO_ELIMINATOR }], "EntryNotActive");
        await refuse([{ entryIdx: n - 1, by: NO_ELIMINATOR }], "EntryNotActive"); // withdrawn
        await refuse([{ entryIdx: n - 2, by: NO_ELIMINATOR }], "EntryNotActive"); // no-show
        await refuse([{ entryIdx: n + r.int(0, 20), by: NO_ELIMINATOR }], "BadEntryIndex");
        await refuse([{ entryIdx: victim, by: victim }], "SelfElimination");
        await refuse([{ entryIdx: victim, by: n + r.int(0, 20) }], "BadEliminator");
        await refuse([{ entryIdx: victim, by: n - 1 }], "BadEliminator"); // credited to a withdrawn entry
        await refuse([{ entryIdx: victim, by: n - 2 }], "BadEliminator"); // credited to a no-show
        await refuse([], "EmptyBatch");

        // Removing every survivor as a no-show would leave nobody to win either.
        await expect(m.markNoShow(t, standing), "markNoShow of every survivor").to.be.revertedWithCustomError(
          manager,
          "WouldLeaveNoSurvivor"
        );
        expect(await snapshot(), "state changed after a refused no-show batch").to.deep.equal(before);

        // Busting every survivor would leave nobody to win.
        await refuse(standing.map((i) => ({ entryIdx: i, by: NO_ELIMINATOR })), "WouldLeaveNoSurvivor");

        // A batch is atomic: a legal bust followed by an illegal one changes nothing.
        await refuse(
          [
            { entryIdx: victim, by: other },
            { entryIdx: victim, by: other }, // the same entry twice
          ],
          "EntryNotActive"
        );
        expect((await manager.entryAt(t, victim)).status, "victim must still be in").to.equal(1);

        // And after all that, a legal bust still works and moves the state forward.
        await m.eliminate(t, [{ entryIdx: victim, by: other }]);
        expect((await snapshot()).elim).to.equal(before.elim + 1);
        expect((await snapshot()).hash).to.not.equal(before.hash);
      });
    }
  });
});
