import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PlayerRegistry, TournamentManager } from "../typechain-types";

const DAY = 24 * 60 * 60;
const GRACE = 60 * 60; // one hour
const LATE_REG = 4 * 60 * 60; // four hours after start

const name32 = (s: string) => ethers.encodeBytes32String(s);
const ko = (entryIdx: number, by: number = 65535) => ({ entryIdx, by });

describe("TournamentManager", () => {
  let registry: PlayerRegistry;
  let manager: TournamentManager;
  let superuser: HardhatEthersSigner;
  let director: HardhatEthersSigner;
  let players: HardhatEthersSigner[];
  let start: number;
  let closesAt: number;

  /** Registers `n` players in the registry and returns their userIds. */
  async function enrol(n: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      await registry.connect(players[i]).claimUsername(name32(`player${i}`));
      ids.push(await registry.userIdOf(players[i].address));
    }
    return ids;
  }

  /** Self-registers the first `n` players for tournament 0. */
  async function registerAll(n: number) {
    for (let i = 0; i < n; i++) {
      await manager.connect(players[i]).register(0);
    }
  }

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
    start = now + DAY;
    closesAt = start + LATE_REG;

    await manager.createSeason(now, now + 365 * DAY);
    await manager.createTournament(0, director.address);
  });

  describe("registration", () => {
    it("lets a player self-register and rejects a second entry (freezeout)", async () => {
      await enrol(1);
      await expect(manager.connect(players[0]).register(0))
        .to.emit(manager, "Registered")
        .withArgs(0, 0, await registry.userIdOf(players[0].address));

      expect((await manager.tournaments(0)).confirmedCount).to.equal(1);
      await expect(
        manager.connect(players[0]).register(0)
      ).to.be.revertedWithCustomError(manager, "AlreadyEntered");
    });

    it("refuses an account with no claimed username", async () => {
      await expect(
        manager.connect(players[0]).register(0)
      ).to.be.revertedWithCustomError(manager, "NotRegisteredPlayer");
    });

    it("allows late registration while the tournament is running", async () => {
      await enrol(2);
      await manager.connect(players[0]).register(0);
      await manager.connect(director).startTournament(0);

      await time.increaseTo(start + 60 * 60);
      await expect(manager.connect(players[1]).register(0)).to.emit(
        manager,
        "Registered"
      );
      expect((await manager.tournaments(0)).confirmedCount).to.equal(2);
    });

    it("closes registration at the late-reg deadline", async () => {
      await enrol(2);
      await manager.connect(players[0]).register(0);
      await manager.connect(director).startTournament(0);

      await manager.connect(director).closeLateReg(0);
      await expect(
        manager.connect(players[1]).register(0)
      ).to.be.revertedWithCustomError(manager, "LateRegHasClosed");
    });

    it("frees the slot on withdrawal and decrements the field", async () => {
      await enrol(1);
      await manager.connect(players[0]).register(0);
      await manager.connect(players[0]).withdraw(0);

      expect((await manager.tournaments(0)).confirmedCount).to.equal(0);
      const [found] = await manager.activeEntryOf(
        0,
        await registry.userIdOf(players[0].address)
      );
      expect(found).to.equal(false);
    });
  });

  describe("no-shows", () => {
    beforeEach(async () => {
      await enrol(3);
      await registerAll(3);
      await manager.connect(director).startTournament(0);
    });

    it("cannot be removed before play starts", async () => {
      // Nobody is a no-show before cards are in the air.
      await manager.createTournament(0, director.address);
      await manager.connect(players[0]).register(1);

      await expect(
        manager.connect(director).markNoShow(1, [0])
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
    });

    it("can be removed while the field is still open", async () => {
      await expect(manager.connect(director).markNoShow(0, [2]))
        .to.emit(manager, "NoShowRemoved")
        .withArgs(0, 2, await registry.userIdOf(players[2].address));

      expect((await manager.tournaments(0)).confirmedCount).to.equal(2);
    });

    it("cannot be removed once the field is final", async () => {
      await manager.connect(director).closeLateReg(0);
      await expect(
        manager.connect(director).markNoShow(0, [2])
      ).to.be.revertedWithCustomError(manager, "LateRegHasClosed");
    });

    it("is refused to anyone but the director", async () => {
      await expect(
        manager.connect(superuser).markNoShow(0, [2])
      ).to.be.revertedWithCustomError(manager, "NotDirector");
    });
  });

  describe("eliminations and derived places", () => {
    beforeEach(async () => {
      await enrol(9);
      await registerAll(9);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);
    });

    it("derives places counting down from the field size", async () => {
      // Players 8, 7, 6 ... bust in that order.
      for (const idx of [8, 7, 6, 5, 4, 3, 2, 1]) {
        await manager.connect(director).eliminate(0, [ko(idx)]);
      }
      await manager.connect(director).finish(0, ethers.ZeroHash);

      expect(await manager.placeOf(0, 8)).to.equal(9); // first out, last place
      expect(await manager.placeOf(0, 1)).to.equal(2); // last out, runner-up
      expect(await manager.placeOf(0, 0)).to.equal(1); // never eliminated
    });

    it("orders a simultaneous bust worst-finish-first", async () => {
      for (const idx of [8, 7, 6, 5, 4, 3]) {
        await manager.connect(director).eliminate(0, [ko(idx)]);
      }
      // Two bust on the same hand: index 2 had the shorter stack, so finishes 3rd.
      await manager.connect(director).eliminate(0, [ko(2), ko(1)]);
      await manager.connect(director).finish(0, ethers.ZeroHash);

      expect(await manager.placeOf(0, 2)).to.equal(3);
      expect(await manager.placeOf(0, 1)).to.equal(2);
      expect(await manager.placeOf(0, 0)).to.equal(1);
    });

    it("never lets the field be emptied", async () => {
      for (const idx of [8, 7, 6, 5, 4, 3, 2, 1]) {
        await manager.connect(director).eliminate(0, [ko(idx)]);
      }
      await expect(
        manager.connect(director).eliminate(0, [ko(0)])
      ).to.be.revertedWithCustomError(manager, "WouldLeaveNoSurvivor");
    });

    it("refuses to eliminate the same entry twice", async () => {
      await manager.connect(director).eliminate(0, [ko(8)]);
      await expect(
        manager.connect(director).eliminate(0, [ko(8)])
      ).to.be.revertedWithCustomError(manager, "EntryNotActive");
    });

    it("yields an exact permutation of 1..confirmedCount", async () => {
      for (const idx of [8, 7, 6, 5, 4, 3, 2, 1]) {
        await manager.connect(director).eliminate(0, [ko(idx)]);
      }
      await manager.connect(director).finish(0, ethers.ZeroHash);

      const places: number[] = [];
      for (let i = 0; i < 9; i++) {
        places.push(Number(await manager.placeOf(0, i)));
      }
      expect([...places].sort((a, b) => a - b)).to.deep.equal([
        1, 2, 3, 4, 5, 6, 7, 8, 9,
      ]);
    });
  });

  describe("late registration after a bust", () => {
    it("places an early bust below players who entered after them", async () => {
      await enrol(3);
      await registerAll(2);
      await manager.connect(director).startTournament(0);

      // Entry 1 busts while late registration is still open.
      await manager.connect(director).eliminate(0, [ko(1)]);

      // A third player enters afterwards, growing the final field to three.
      await manager.connect(players[2]).register(0);
      await manager.connect(director).closeLateReg(0);
      await manager.connect(director).eliminate(0, [ko(2)]);
      await manager.connect(director).finish(0, ethers.ZeroHash);

      // The early bust finishes 3rd, not 2nd: the formula counts the final field.
      expect(await manager.placeOf(0, 1)).to.equal(3);
      expect(await manager.placeOf(0, 2)).to.equal(2);
      expect(await manager.placeOf(0, 0)).to.equal(1);
    });
  });

  describe("no re-entry after a bust", () => {
    beforeEach(async () => {
      await enrol(3);
      await registerAll(3);
      await manager.connect(director).startTournament(0);
    });

    it("refuses a busted player while late registration is still open", async () => {
      await manager.connect(director).eliminate(0, [ko(1)]);

      await expect(
        manager.connect(players[1]).register(0)
      ).to.be.revertedWithCustomError(manager, "AlreadyEntered");
      expect((await manager.tournaments(0)).confirmedCount).to.equal(3);
      expect(await manager.entryCount(0)).to.equal(3);
    });

    it("refuses them after moving to a recovered account", async () => {
      await manager.connect(director).eliminate(0, [ko(1)]);
      const id = await registry.userIdOf(players[1].address);
      await registry.recoverAccount(id, players[5].address, "lost passkey");

      await expect(
        manager.connect(players[5]).register(0)
      ).to.be.revertedWithCustomError(manager, "AlreadyEntered");
    });

    it("reports no active entry for a busted player", async () => {
      const id = await registry.userIdOf(players[1].address);
      expect(await manager.activeEntryOf(0, id)).to.deep.equal([true, 1n]);

      await manager.connect(director).eliminate(0, [ko(1)]);
      expect(await manager.activeEntryOf(0, id)).to.deep.equal([false, 0n]);
    });

    it("still lets a removed no-show register when they turn up late", async () => {
      await manager.connect(director).markNoShow(0, [2]);
      await expect(manager.connect(players[2]).register(0)).to.emit(manager, "Registered");
      expect((await manager.tournaments(0)).confirmedCount).to.equal(3);
    });

    it("does not stop a busted player entering another tournament", async () => {
      await manager.connect(director).eliminate(0, [ko(1)]);
      await manager.createTournament(0, director.address);
      await expect(manager.connect(players[1]).register(1)).to.emit(manager, "Registered");
    });
  });

  describe("closing the field before the start", () => {
    it("is refused, leaving registration, withdrawal and no-show removal working", async () => {
      await enrol(4);
      await registerAll(3);
      await expect(
        manager.connect(director).closeLateReg(0)
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
      expect((await manager.tournaments(0)).lateRegOpen).to.equal(true);

      await manager.connect(players[3]).register(0);
      await manager.connect(players[0]).withdraw(0);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).markNoShow(0, [1]);

      await expect(manager.connect(director).closeLateReg(0))
        .to.emit(manager, "LateRegClosed")
        .withArgs(0, 2);
    });

    it("means a closed field can no longer shrink", async () => {
      await enrol(2);
      await registerAll(2);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);

      await expect(
        manager.connect(players[0]).withdraw(0)
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
      expect((await manager.tournaments(0)).confirmedCount).to.equal(2);
    });
  });

  describe("finish and lock", () => {
    beforeEach(async () => {
      await enrol(3);
      await registerAll(3);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);
    });

    it("refuses to finish while players remain", async () => {
      await manager.connect(director).eliminate(0, [ko(2)]);
      await expect(
        manager.connect(director).finish(0, ethers.ZeroHash)
      ).to.be.revertedWithCustomError(manager, "NotFinished");
    });

    it("locks only after the director finalizes, and only by the superuser", async () => {
      await manager.connect(director).eliminate(0, [ko(2)]);
      await manager.connect(director).eliminate(0, [ko(1)]);

      await expect(manager.lockResults(0)).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );

      const logRoot = ethers.keccak256(ethers.toUtf8Bytes("local log head"));
      await manager.connect(director).finish(0, logRoot);

      await expect(
        manager.connect(director).lockResults(0)
      ).to.be.revertedWithCustomError(manager, "OwnableUnauthorizedAccount");

      await expect(manager.lockResults(0))
        .to.emit(manager, "ResultsLocked")
        .withArgs(0, await manager.computeResultsHash(0), logRoot);

      expect((await manager.tournaments(0)).status).to.equal(3); // Locked
    });

    it("freezes all state once locked", async () => {
      await manager.connect(director).eliminate(0, [ko(2)]);
      await manager.connect(director).eliminate(0, [ko(1)]);
      await manager.connect(director).finish(0, ethers.ZeroHash);
      await manager.lockResults(0);

      await expect(
        manager.connect(director).eliminate(0, [ko(0)])
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
      await expect(
        manager.connect(players[0]).register(0)
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
      await expect(
        manager.connect(director).markNoShow(0, [0])
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
    });

    it("amends without mutating the locked result", async () => {
      await manager.connect(director).eliminate(0, [ko(2)]);
      await manager.connect(director).eliminate(0, [ko(1)]);
      await manager.connect(director).finish(0, ethers.ZeroHash);
      await manager.lockResults(0);

      const before = (await manager.tournaments(0)).resultsHash;
      const corrected = ethers.keccak256(ethers.toUtf8Bytes("corrected"));

      await expect(manager.amend(0, corrected, "seats 3 and 4 transposed"))
        .to.emit(manager, "ResultsAmended")
        .withArgs(0, corrected, "seats 3 and 4 transposed");

      expect((await manager.tournaments(0)).resultsHash).to.equal(before);
      expect(await manager.placeOf(0, 2)).to.equal(3);
    });
  });
});
