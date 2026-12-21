import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PlayerRegistry, TournamentManager } from "../typechain-types";

const DAY = 24 * 60 * 60;
const GRACE = 60 * 60;
const LATE_REG = 4 * 60 * 60;
const FIELD = 6;
const NO_ELIMINATOR = 65535;

const name32 = (s: string) => ethers.encodeBytes32String(s);
const ko = (entryIdx: number, by: number = NO_ELIMINATOR) => ({ entryIdx, by });

describe("knockouts", () => {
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
    const start = now + DAY;
    const closesAt = start + LATE_REG;

    await manager.createSeason(now, now + 365 * DAY);
    await manager.createTournament(0, director.address);

    for (let i = 0; i < FIELD; i++) {
      await registry.connect(players[i]).claimUsername(name32(`p-${i}`));
      await manager.connect(players[i]).register(0);
    }
    await manager.connect(director).startTournament(0);
    await manager.connect(director).closeLateReg(0);
  });

  it("records who knocked each player out", async () => {
    await manager.connect(director).eliminate(0, [ko(5, 2)]);
    await manager.connect(director).eliminate(0, [ko(4, 0)]);

    expect(await manager.eliminatorOf(0, 5)).to.equal(2);
    expect(await manager.eliminatorOf(0, 4)).to.equal(0);
  });

  it("emits the eliminator on the event", async () => {
    await expect(manager.connect(director).eliminate(0, [ko(5, 2)]))
      .to.emit(manager, "Eliminated")
      .withArgs(0, 5, await registry.userIdOf(players[5].address), 1, 2);
  });

  it("credits one player with both busts on a shared hand", async () => {
    await manager.connect(director).eliminate(0, [ko(5, 1), ko(4, 1)]);

    expect(await manager.eliminatorOf(0, 5)).to.equal(1);
    expect(await manager.eliminatorOf(0, 4)).to.equal(1);
    expect(await manager.placeOf(0, 5)).to.equal(6);
    expect(await manager.placeOf(0, 4)).to.equal(5);
  });

  it("allows a bust with nobody credited", async () => {
    // Blinded off while absent: no knockout belongs to anyone.
    await manager.connect(director).eliminate(0, [ko(5)]);

    expect(await manager.eliminatorOf(0, 5)).to.equal(NO_ELIMINATOR);
    expect(await manager.placeOf(0, 5)).to.equal(6);
  });

  it("lets the eliminator be someone already eliminated", async () => {
    // A busts to B, then B busts to C in the same hand, recorded in one call.
    await manager.connect(director).eliminate(0, [ko(5, 4), ko(4, 0)]);

    expect(await manager.eliminatorOf(0, 5)).to.equal(4);
    expect(await manager.eliminatorOf(0, 4)).to.equal(0);
  });

  it("rejects a player eliminating themselves", async () => {
    await expect(
      manager.connect(director).eliminate(0, [ko(5, 5)])
    ).to.be.revertedWithCustomError(manager, "SelfElimination");
  });

  it("rejects an eliminator index that does not exist", async () => {
    await expect(
      manager.connect(director).eliminate(0, [ko(5, 99)])
    ).to.be.revertedWithCustomError(manager, "BadEliminator");
  });

  it("rejects a withdrawn player as the eliminator", async () => {
    // Fresh tournament so entry 3 can withdraw before the start.
    await manager.createTournament(0, director.address);

    for (let i = 0; i < 4; i++) {
      await manager.connect(players[i]).register(1);
    }
    await manager.connect(players[3]).withdraw(1);
    await manager.connect(director).startTournament(1);
    await manager.connect(director).closeLateReg(1);

    await expect(
      manager.connect(director).eliminate(1, [{ entryIdx: 2, by: 3 }])
    ).to.be.revertedWithCustomError(manager, "BadEliminator");
  });

  it("leaves the winner with no eliminator", async () => {
    for (const idx of [5, 4, 3, 2, 1]) {
      await manager.connect(director).eliminate(0, [ko(idx, 0)]);
    }
    await manager.connect(director).finish(0, ethers.ZeroHash);

    expect(await manager.placeOf(0, 0)).to.equal(1);
    expect(await manager.eliminatorOf(0, 0)).to.equal(NO_ELIMINATOR);
  });

  it("folds the eliminator into the results hash", async () => {
    const snapshot = await ethers.provider.send("evm_snapshot", []);

    await manager.connect(director).eliminate(0, [ko(5, 2)]);
    const withTwo = (await manager.tournaments(0)).orderHash;

    await ethers.provider.send("evm_revert", [snapshot]);

    // Same bust, different player credited: the commitment must differ.
    await manager.connect(director).eliminate(0, [ko(5, 3)]);
    const withThree = (await manager.tournaments(0)).orderHash;

    expect(withTwo).to.not.equal(withThree);
  });

  it("builds a knockout tally from events alone", async () => {
    await manager.connect(director).eliminate(0, [ko(5, 0)]);
    await manager.connect(director).eliminate(0, [ko(4, 0)]);
    await manager.connect(director).eliminate(0, [ko(3, 1)]);
    await manager.connect(director).eliminate(0, [ko(2)]); // blinded off

    const logs = await manager.queryFilter(manager.filters.Eliminated(0));
    const tally = new Map<number, number>();
    for (const l of logs) {
      const by = Number(l.args.eliminatedBy);
      if (by !== NO_ELIMINATOR) tally.set(by, (tally.get(by) ?? 0) + 1);
    }

    expect(tally.get(0)).to.equal(2);
    expect(tally.get(1)).to.equal(1);
    expect(tally.has(NO_ELIMINATOR)).to.equal(false);
    expect([...tally.values()].reduce((a, b) => a + b, 0)).to.equal(3);
  });
});
