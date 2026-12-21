import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PlayerRegistry, TournamentManager } from "../typechain-types";

/**
 * The contract no longer stores the elimination order — only a running hash of it.
 * These tests stand in for the frontend: replay the Eliminated events, rebuild the
 * standings, and prove the reconstruction is verifiable against the chain.
 */
const DAY = 24 * 60 * 60;
const FIELD = 9;
const NO_ELIMINATOR = 65535;

const coder = ethers.AbiCoder.defaultAbiCoder();
const name32 = (s: string) => ethers.encodeBytes32String(s);
const ko = (entryIdx: number, by: number = NO_ELIMINATOR) => ({ entryIdx, by });

type Bust = { entryIdx: number; by: number };

/** The same fold the contract applies in eliminate(). */
function foldOrder(busts: Bust[]): string {
  let h = ethers.ZeroHash;
  for (const b of busts) {
    h = ethers.keccak256(
      coder.encode(["bytes32", "uint16", "uint16"], [h, b.entryIdx, b.by])
    );
  }
  return h;
}

describe("frontend reconstruction", () => {
  let registry: PlayerRegistry;
  let manager: TournamentManager;
  let superuser: HardhatEthersSigner;
  let director: HardhatEthersSigner;
  let players: HardhatEthersSigner[];

  beforeEach(async () => {
    const signers = await ethers.getSigners();
    [superuser, director] = signers;
    players = signers.slice(2);

    registry = await (
      await ethers.getContractFactory("PlayerRegistry")
    ).deploy(superuser.address);
    manager = await (
      await ethers.getContractFactory("TournamentManager")
    ).deploy(superuser.address, await registry.getAddress());

    const now = await time.latest();
    await manager.createSeason(now, now + 365 * DAY);
    await manager.createTournament(0, director.address);

    for (let i = 0; i < FIELD; i++) {
      await registry.connect(players[i]).claimUsername(name32(`p${i}`));
      await manager.connect(players[i]).register(0);
    }
    await manager.connect(director).startTournament(0);
    await manager.connect(director).closeLateReg(0);
  });

  /** Replays Eliminated events in chain order, exactly as the frontend would. */
  async function replayOrder(): Promise<Bust[]> {
    const logs = await manager.queryFilter(manager.filters.Eliminated(0));
    return logs
      .sort((a, b) =>
        a.blockNumber === b.blockNumber
          ? a.index - b.index
          : a.blockNumber - b.blockNumber
      )
      .map((l) => ({
        entryIdx: Number(l.args.entryIdx),
        by: Number(l.args.eliminatedBy),
      }));
  }

  it("rebuilds the order from events, including a simultaneous bust", async () => {
    for (const idx of [8, 7, 6, 5, 4]) {
      await manager.connect(director).eliminate(0, [ko(idx)]);
    }
    // Two players bust on one hand, in one transaction.
    await manager.connect(director).eliminate(0, [ko(3), ko(2)]);
    await manager.connect(director).eliminate(0, [ko(1)]);

    expect((await replayOrder()).map((b) => b.entryIdx)).to.deep.equal([
      8, 7, 6, 5, 4, 3, 2, 1,
    ]);
  });

  it("reconstructs a hash the chain agrees with", async () => {
    for (const idx of [8, 7, 6, 5, 4]) {
      await manager.connect(director).eliminate(0, [ko(idx, 0)]);
    }
    await manager.connect(director).eliminate(0, [ko(3, 1), ko(2, 1)]);
    await manager.connect(director).eliminate(0, [ko(1, 0)]);
    await manager.connect(director).finish(0, ethers.ZeroHash);
    await manager.lockResults(0);

    const order = await replayOrder();
    const confirmedCount = (await manager.tournaments(0)).confirmedCount;

    const rebuilt = ethers.keccak256(
      coder.encode(
        ["uint32", "uint32", "bytes32"],
        [0, confirmedCount, foldOrder(order)]
      )
    );

    expect(rebuilt).to.equal(await manager.computeResultsHash(0));
    expect(rebuilt).to.equal((await manager.tournaments(0)).resultsHash);
  });

  it("detects a reordered replay", async () => {
    for (const idx of [8, 7, 6, 5, 4, 3, 2, 1]) {
      await manager.connect(director).eliminate(0, [ko(idx, 0)]);
    }

    const order = await replayOrder();
    const tampered = [...order];
    [tampered[2], tampered[3]] = [tampered[3], tampered[2]];

    expect(foldOrder(tampered)).to.not.equal(foldOrder(order));
    expect(foldOrder(order)).to.equal((await manager.tournaments(0)).orderHash);
  });

  it("detects an omitted elimination", async () => {
    for (const idx of [8, 7, 6, 5, 4, 3, 2, 1]) {
      await manager.connect(director).eliminate(0, [ko(idx, 0)]);
    }

    const order = await replayOrder();
    expect(foldOrder(order.slice(0, -1))).to.not.equal(
      (await manager.tournaments(0)).orderHash
    );
  });

  it("detects a substituted knockout", async () => {
    for (const idx of [8, 7, 6, 5, 4, 3, 2, 1]) {
      await manager.connect(director).eliminate(0, [ko(idx, 0)]);
    }

    const order = await replayOrder();
    const tampered = order.map((b, i) => (i === 0 ? { ...b, by: 1 } : b));

    expect(foldOrder(tampered)).to.not.equal(
      (await manager.tournaments(0)).orderHash
    );
  });

  it("rebuilds every finishing place without reading contract state", async () => {
    for (const idx of [8, 7, 6, 5, 4, 3, 2, 1]) {
      await manager.connect(director).eliminate(0, [ko(idx, 0)]);
    }
    await manager.connect(director).finish(0, ethers.ZeroHash);

    const order = await replayOrder();
    const confirmedCount = Number((await manager.tournaments(0)).confirmedCount);

    // place_k = confirmedCount - k, and whoever never appears is the winner.
    const places = new Map<number, number>();
    order.forEach((b, k) => places.set(b.entryIdx, confirmedCount - k));
    for (let i = 0; i < FIELD; i++) {
      if (!places.has(i)) places.set(i, 1);
    }

    for (let i = 0; i < FIELD; i++) {
      expect(places.get(i)).to.equal(Number(await manager.placeOf(0, i)));
    }
    expect([...places.values()].sort((a, b) => a - b)).to.deep.equal([
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  it("agrees with the elimPos carried on each event", async () => {
    for (const idx of [8, 7, 6, 5]) {
      await manager.connect(director).eliminate(0, [ko(idx, 0)]);
    }
    await manager.connect(director).eliminate(0, [ko(4, 0), ko(3, 0)]);

    const logs = await manager.queryFilter(manager.filters.Eliminated(0));
    for (const l of logs) {
      const entry = await manager.entryAt(0, l.args.entryIdx);
      expect(entry.elimPosPlus1).to.equal(l.args.elimPos);
    }
  });

  it("finds a player's whole season in one log query", async () => {
    // The reason these events are kept: one filtered query, not a call per tournament.
    await manager.createTournament(0, director.address);
    await manager.connect(players[0]).register(1);
    await manager.connect(players[1]).register(1);

    // Filter args are positional over every parameter, indexed or not.
    const mine = await manager.queryFilter(
      manager.filters.Registered(
        null,
        null,
        await registry.userIdOf(players[0].address)
      )
    );

    expect(mine.map((l) => Number(l.args.tournamentId))).to.deep.equal([0, 1]);
  });
});
