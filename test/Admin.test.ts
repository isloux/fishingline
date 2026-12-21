import { expect } from "chai";
import { ethers } from "hardhat";
import { time, impersonateAccount, setBalance } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PlayerRegistry, TournamentManager, TournamentPaymaster } from "../typechain-types";

/**
 * Administrative paths and revert branches that the scenario suites do not reach:
 * season and director management, cancellation, access control, input validation,
 * and the paymaster's owner-only configuration.
 */
const DAY = 24 * 60 * 60;
const CANCELLED = 4;
const NO_ELIMINATOR = 65535;
const BOOTLOADER = "0x0000000000000000000000000000000000008001";
const GENERAL_FLOW = ethers.id("general(bytes)").slice(0, 10);

const name32 = (s: string) => ethers.encodeBytes32String(s);

describe("administration", () => {
  let registry: PlayerRegistry;
  let manager: TournamentManager;
  let superuser: HardhatEthersSigner;
  let director: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;
  let players: HardhatEthersSigner[];

  async function enrol(n: number) {
    for (let i = 0; i < n; i++) {
      await registry.connect(players[i]).claimUsername(name32(`player${i}`));
    }
  }

  async function enrolAndRegister(n: number) {
    await enrol(n);
    for (let i = 0; i < n; i++) await manager.connect(players[i]).register(0);
  }

  beforeEach(async () => {
    const signers = await ethers.getSigners();
    [superuser, director, stranger] = signers;
    players = signers.slice(3);

    registry = await (await ethers.getContractFactory("PlayerRegistry")).deploy(superuser.address);
    manager = await (
      await ethers.getContractFactory("TournamentManager")
    ).deploy(superuser.address, await registry.getAddress());

    const now = await time.latest();
    await manager.createSeason(now, now + 365 * DAY);
    await manager.createTournament(0, director.address);
  });

  describe("seasons", () => {
    it("closes a season, after which no tournament can be created in it", async () => {
      await expect(manager.closeSeason(0)).to.emit(manager, "SeasonClosed").withArgs(0);
      expect((await manager.seasons(0)).open).to.equal(false);

      await expect(
        manager.createTournament(0, director.address)
      ).to.be.revertedWithCustomError(manager, "SeasonClosedError");
    });

    it("leaves tournaments already in a closed season untouched", async () => {
      await manager.closeSeason(0);
      await enrol(1);
      await expect(manager.connect(players[0]).register(0)).to.emit(manager, "Registered");
    });

    it("rejects an unknown season", async () => {
      await expect(manager.closeSeason(7)).to.be.revertedWithCustomError(manager, "UnknownSeason");
      await expect(
        manager.createTournament(7, director.address)
      ).to.be.revertedWithCustomError(manager, "UnknownSeason");
    });

    it("rejects a season that ends at or before its start", async () => {
      const now = await time.latest();
      await expect(manager.createSeason(now + DAY, now)).to.be.revertedWithCustomError(
        manager,
        "BadSchedule"
      );
      await expect(manager.createSeason(now + DAY, now + DAY)).to.be.revertedWithCustomError(
        manager,
        "BadSchedule"
      );
    });

    it("refuses a tournament with no director", async () => {
      await expect(
        manager.createTournament(0, ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(manager, "NotDirector");
    });

    it("counts tournaments per season", async () => {
      await manager.createTournament(0, director.address);
      expect((await manager.seasons(0)).tournamentCount).to.equal(2);
      expect(await manager.tournamentCount()).to.equal(2);
    });
  });

  describe("directors", () => {
    it("hands a tournament to a new director, and the old one loses control", async () => {
      await expect(manager.setDirector(0, stranger.address))
        .to.emit(manager, "DirectorChanged")
        .withArgs(0, stranger.address);

      await expect(
        manager.connect(director).startTournament(0)
      ).to.be.revertedWithCustomError(manager, "NotDirector");
      await expect(manager.connect(stranger).startTournament(0)).to.emit(
        manager,
        "TournamentStarted"
      );
    });

    it("refuses the zero address", async () => {
      await expect(
        manager.setDirector(0, ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(manager, "NotDirector");
    });

    it("refuses an unknown tournament", async () => {
      await expect(
        manager.setDirector(9, stranger.address)
      ).to.be.revertedWithCustomError(manager, "UnknownTournament");
    });

    it("refuses a change once the tournament is cancelled", async () => {
      await manager.cancelTournament(0, "venue closed");
      await expect(
        manager.setDirector(0, stranger.address)
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
    });
  });

  describe("cancellation", () => {
    it("lets the superuser cancel and records the reason", async () => {
      await expect(manager.cancelTournament(0, "venue closed"))
        .to.emit(manager, "TournamentCancelled")
        .withArgs(0, "venue closed");
      expect(Number((await manager.tournaments(0)).status)).to.equal(CANCELLED);
    });

    it("lets the tournament's own director cancel, also while running", async () => {
      await manager.connect(director).startTournament(0);
      await expect(manager.connect(director).cancelTournament(0, "fire alarm")).to.emit(
        manager,
        "TournamentCancelled"
      );
    });

    it("refuses anyone else, including another tournament's director", async () => {
      await expect(
        manager.connect(stranger).cancelTournament(0, "nope")
      ).to.be.revertedWithCustomError(manager, "NotDirector");

      await manager.createTournament(0, stranger.address);
      await expect(
        manager.connect(stranger).cancelTournament(0, "not mine")
      ).to.be.revertedWithCustomError(manager, "NotDirector");
    });

    it("refuses an unknown tournament", async () => {
      await expect(manager.cancelTournament(5, "x")).to.be.revertedWithCustomError(
        manager,
        "UnknownTournament"
      );
    });

    it("freezes a cancelled tournament", async () => {
      await enrol(2);
      await manager.connect(players[0]).register(0);
      await manager.cancelTournament(0, "venue closed");

      await expect(manager.connect(players[1]).register(0)).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );
      await expect(manager.connect(players[0]).withdraw(0)).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );
      await expect(manager.connect(director).startTournament(0)).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );
      await expect(manager.cancelTournament(0, "again")).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );
    });

    it("cannot cancel a finished tournament", async () => {
      await enrolAndRegister(2);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);
      await manager.connect(director).eliminate(0, [{ entryIdx: 1, by: 0 }]);
      await manager.connect(director).finish(0, ethers.ZeroHash);

      await expect(manager.cancelTournament(0, "too late")).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );
    });
  });

  describe("access control", () => {
    it("restricts owner functions to the superuser", async () => {
      const m = manager.connect(stranger);
      const now = await time.latest();
      const calls: (() => Promise<unknown>)[] = [
        () => m.createSeason(now, now + DAY),
        () => m.closeSeason(0),
        () => m.createTournament(0, director.address),
        () => m.setDirector(0, stranger.address),
        () => m.lockResults(0),
        () => m.amend(0, ethers.ZeroHash, "x"),
      ];
      for (const c of calls) {
        await expect(c()).to.be.revertedWithCustomError(manager, "OwnableUnauthorizedAccount");
      }
    });

    it("restricts director functions to that tournament's director", async () => {
      const m = manager.connect(stranger);
      const calls: (() => Promise<unknown>)[] = [
        () => m.startTournament(0),
        () => m.closeLateReg(0),
        () => m.markNoShow(0, [0]),
        () => m.eliminate(0, [{ entryIdx: 0, by: NO_ELIMINATOR }]),
        () => m.finish(0, ethers.ZeroHash),
      ];
      for (const c of calls) {
        await expect(c()).to.be.revertedWithCustomError(manager, "NotDirector");
      }
    });

    it("does not let the superuser act as director", async () => {
      await expect(manager.startTournament(0)).to.be.revertedWithCustomError(
        manager,
        "NotDirector"
      );
    });
  });

  describe("unknown tournament ids", () => {
    it("rejects every entry point", async () => {
      const calls: (() => Promise<unknown>)[] = [
        () => manager.connect(players[0]).register(99),
        () => manager.connect(players[0]).withdraw(99),
        () => manager.connect(director).startTournament(99),
        () => manager.connect(director).closeLateReg(99),
        () => manager.connect(director).markNoShow(99, [0]),
        () => manager.connect(director).eliminate(99, [{ entryIdx: 0, by: NO_ELIMINATOR }]),
        () => manager.connect(director).finish(99, ethers.ZeroHash),
        () => manager.lockResults(99),
        () => manager.amend(99, ethers.ZeroHash, "x"),
        () => manager.placeOf(99, 0),
      ];
      for (const c of calls) {
        await expect(c()).to.be.revertedWithCustomError(manager, "UnknownTournament");
      }
    });
  });

  describe("input validation", () => {
    it("rejects entry indexes past the end of the field", async () => {
      await enrolAndRegister(2);
      await manager.connect(director).startTournament(0);

      await expect(manager.entryAt(0, 5)).to.be.revertedWithCustomError(manager, "BadEntryIndex");
      await expect(manager.eliminatorOf(0, 5)).to.be.revertedWithCustomError(
        manager,
        "BadEntryIndex"
      );
      await expect(manager.placeOf(0, 5)).to.be.revertedWithCustomError(manager, "BadEntryIndex");
      await expect(
        manager.connect(director).markNoShow(0, [5])
      ).to.be.revertedWithCustomError(manager, "BadEntryIndex");
      await expect(
        manager.connect(director).eliminate(0, [{ entryIdx: 5, by: NO_ELIMINATOR }])
      ).to.be.revertedWithCustomError(manager, "BadEntryIndex");
    });

    it("rejects empty batches", async () => {
      await enrolAndRegister(2);
      await manager.connect(director).startTournament(0);

      await expect(manager.connect(director).markNoShow(0, [])).to.be.revertedWithCustomError(
        manager,
        "EmptyBatch"
      );
      await expect(manager.connect(director).eliminate(0, [])).to.be.revertedWithCustomError(
        manager,
        "EmptyBatch"
      );
    });

    it("refuses to finish while late registration is still open", async () => {
      await enrolAndRegister(2);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).eliminate(0, [{ entryIdx: 1, by: 0 }]);

      await expect(
        manager.connect(director).finish(0, ethers.ZeroHash)
      ).to.be.revertedWithCustomError(manager, "LateRegStillOpen");
    });

    it("refuses registration by a deactivated player", async () => {
      await enrol(1);
      const id = await registry.userIdOf(players[0].address);
      await registry.setActive(id, false);

      await expect(manager.connect(players[0]).register(0)).to.be.revertedWithCustomError(
        manager,
        "PlayerInactive"
      );

      await registry.setActive(id, true);
      await expect(manager.connect(players[0]).register(0)).to.emit(manager, "Registered");
    });

    it("refuses withdrawal without an entry", async () => {
      await enrol(1);
      await expect(manager.connect(players[0]).withdraw(0)).to.be.revertedWithCustomError(
        manager,
        "NoActiveEntry"
      );
      await expect(manager.connect(stranger).withdraw(0)).to.be.revertedWithCustomError(
        manager,
        "NotRegisteredPlayer"
      );
    });
  });

  describe("state guards", () => {
    it("refuses to close late registration twice", async () => {
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);
      await expect(manager.connect(director).closeLateReg(0)).to.be.revertedWithCustomError(
        manager,
        "LateRegHasClosed"
      );
    });

    it("refuses to mark a withdrawn or already removed entry as a no-show", async () => {
      await enrolAndRegister(3);
      await manager.connect(players[1]).withdraw(0);
      await manager.connect(director).startTournament(0);

      await expect(
        manager.connect(director).markNoShow(0, [1])
      ).to.be.revertedWithCustomError(manager, "EntryNotActive");

      await manager.connect(director).markNoShow(0, [2]);
      await expect(
        manager.connect(director).markNoShow(0, [2])
      ).to.be.revertedWithCustomError(manager, "EntryNotActive");
    });

    it("will not remove the last survivor as a no-show", async () => {
      await enrolAndRegister(3);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).eliminate(0, [
        { entryIdx: 2, by: NO_ELIMINATOR },
        { entryIdx: 1, by: NO_ELIMINATOR },
      ]); // entry 0 is the only one left standing

      await expect(manager.connect(director).markNoShow(0, [0])).to.be.revertedWithCustomError(
        manager,
        "WouldLeaveNoSurvivor"
      );

      // Nothing moved, and the tournament can still finish.
      const tn = await manager.tournaments(0);
      expect(tn.confirmedCount).to.equal(3);
      expect((await manager.entryAt(0, 0)).status).to.equal(1); // still Registered
      await manager.connect(director).closeLateReg(0);
      await expect(manager.connect(director).finish(0, ethers.ZeroHash)).to.emit(
        manager,
        "ResultsFinalized"
      );
    });

    it("will not remove every remaining entry in one batch", async () => {
      await enrolAndRegister(3);
      await manager.connect(director).startTournament(0);

      // Two of three is fine; all three would leave no one to win, so the batch reverts whole.
      await expect(
        manager.connect(director).markNoShow(0, [0, 1, 2])
      ).to.be.revertedWithCustomError(manager, "WouldLeaveNoSurvivor");
      expect((await manager.tournaments(0)).confirmedCount).to.equal(3);

      await manager.connect(director).markNoShow(0, [1, 2]);
      expect((await manager.tournaments(0)).confirmedCount).to.equal(1);
      await expect(manager.connect(director).markNoShow(0, [0])).to.be.revertedWithCustomError(
        manager,
        "WouldLeaveNoSurvivor"
      );
    });

    it("still removes a no-show while others are standing", async () => {
      await enrolAndRegister(3);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).eliminate(0, [{ entryIdx: 2, by: NO_ELIMINATOR }]);

      await expect(manager.connect(director).markNoShow(0, [1])).to.emit(manager, "NoShowRemoved");
      expect((await manager.tournaments(0)).confirmedCount).to.equal(2);
    });

    it("refuses to finish a tournament that is not running", async () => {
      await expect(
        manager.connect(director).finish(0, ethers.ZeroHash)
      ).to.be.revertedWithCustomError(manager, "WrongStatus");

      await manager.cancelTournament(0, "venue closed");
      await expect(
        manager.connect(director).finish(0, ethers.ZeroHash)
      ).to.be.revertedWithCustomError(manager, "WrongStatus");
    });

    it("refuses to amend a result that is not locked yet", async () => {
      await expect(manager.amend(0, ethers.ZeroHash, "x")).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );

      await enrolAndRegister(2);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);
      await manager.connect(director).eliminate(0, [{ entryIdx: 1, by: 0 }]);
      await manager.connect(director).finish(0, ethers.ZeroHash);

      await expect(manager.amend(0, ethers.ZeroHash, "x")).to.be.revertedWithCustomError(
        manager,
        "WrongStatus"
      );
    });
  });

  describe("placeOf", () => {
    it("is 0 while undecided, and stays 0 for withdrawn and no-show entries", async () => {
      await enrolAndRegister(4);
      await manager.connect(players[3]).withdraw(0); // entry 3
      await manager.connect(director).startTournament(0);
      await manager.connect(director).markNoShow(0, [2]);

      // Nobody has a place until the result is decided.
      for (let i = 0; i < 4; i++) expect(await manager.placeOf(0, i)).to.equal(0);

      await manager.connect(director).closeLateReg(0);
      await manager.connect(director).eliminate(0, [{ entryIdx: 1, by: 0 }]);
      await manager.connect(director).finish(0, ethers.ZeroHash);

      expect(await manager.placeOf(0, 0)).to.equal(1); // winner
      expect(await manager.placeOf(0, 1)).to.equal(2); // the one bust
      expect(await manager.placeOf(0, 2)).to.equal(0); // no-show
      expect(await manager.placeOf(0, 3)).to.equal(0); // withdrawn
    });

    it("gives an eliminated entry its place before the tournament is finished", async () => {
      await enrolAndRegister(3);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);
      await manager.connect(director).eliminate(0, [{ entryIdx: 2, by: 0 }]);

      expect(await manager.placeOf(0, 2)).to.equal(3);
      expect(await manager.placeOf(0, 0)).to.equal(0); // still in
    });
  });

  describe("activeEntryOf", () => {
    it("reports no entry for a player who never registered", async () => {
      const [found, idx] = await manager.activeEntryOf(0, ethers.ZeroHash);
      expect(found).to.equal(false);
      expect(idx).to.equal(0);
    });

    it("reports the entry index for a registered player", async () => {
      await enrolAndRegister(3);
      const [found, idx] = await manager.activeEntryOf(
        0,
        await registry.userIdOf(players[2].address)
      );
      expect(found).to.equal(true);
      expect(idx).to.equal(2);
    });
  });

  describe("entry views", () => {
    it("reports the field size and every entry in registration order", async () => {
      expect(await manager.entryCount(0)).to.equal(0);
      expect(await manager.allEntries(0)).to.have.length(0);

      await enrolAndRegister(3);
      expect(await manager.entryCount(0)).to.equal(3);

      const all = await manager.allEntries(0);
      expect(all).to.have.length(3);
      for (let i = 0; i < 3; i++) {
        const one = await manager.entryAt(0, i);
        expect(all[i].player).to.equal(one.player);
        expect(all[i].player).to.equal(await registry.userIdOf(players[i].address));
      }
    });

    it("keeps withdrawn entries in the list but not in the confirmed count", async () => {
      await enrolAndRegister(3);
      await manager.connect(players[1]).withdraw(0);

      expect(await manager.entryCount(0)).to.equal(3);
      expect((await manager.tournaments(0)).confirmedCount).to.equal(2);
      expect((await manager.activeEntryOf(0, await registry.userIdOf(players[1].address)))[0]).to
        .be.false;
    });
  });
});

describe("paymaster administration", () => {
  let paymaster: TournamentPaymaster;
  let owner: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;
  let sender: HardhatEthersSigner;
  let bootloader: HardhatEthersSigner;
  let target: string;
  let data: string;

  const SEL = "0x12345678";

  /** The Transaction tuple the bootloader hands a paymaster. */
  const tx = (paymasterInput: string, gasLimit = 1_000_000n) => ({
    txType: 113n,
    from: BigInt(sender.address),
    to: BigInt(target),
    gasLimit,
    gasPerPubdataByteLimit: 800n,
    maxFeePerGas: 250_000_000n,
    maxPriorityFeePerGas: 0n,
    paymaster: 0n,
    nonce: 0n,
    value: 0n,
    reserved: [0n, 0n, 0n, 0n] as [bigint, bigint, bigint, bigint],
    data,
    signature: "0x",
    factoryDeps: [] as string[],
    paymasterInput,
    reservedDynamic: "0x",
  });

  const generalInput = () =>
    GENERAL_FLOW + ethers.AbiCoder.defaultAbiCoder().encode(["bytes"], ["0x"]).slice(2);

  const validate = (t: ReturnType<typeof tx>) =>
    paymaster
      .connect(bootloader)
      .validateAndPayForPaymasterTransaction(ethers.ZeroHash, ethers.ZeroHash, t);

  beforeEach(async () => {
    [owner, stranger, sender] = await ethers.getSigners();

    const registry = await (await ethers.getContractFactory("PlayerRegistry")).deploy(owner.address);
    const manager = await (
      await ethers.getContractFactory("TournamentManager")
    ).deploy(owner.address, await registry.getAddress());
    target = await manager.getAddress();
    data = SEL + "00".repeat(32);

    paymaster = await (
      await ethers.getContractFactory("TournamentPaymaster")
    ).deploy(owner.address, await registry.getAddress(), 60, 3_000_000n, ethers.parseEther("10"), 10);
    await registry.connect(sender).claimUsername(name32("sender"));
    await paymaster.setAllowed(target, SEL, 2); // Audience.Player
    await owner.sendTransaction({ to: await paymaster.getAddress(), value: ethers.parseEther("1") });

    await impersonateAccount(BOOTLOADER);
    await setBalance(BOOTLOADER, ethers.parseEther("1"));
    bootloader = await ethers.getSigner(BOOTLOADER);
  });

  describe("paymasterInput", () => {
    it("refuses input too short to hold a flow selector", async () => {
      await expect(validate(tx("0x"))).to.be.revertedWithCustomError(
        paymaster,
        "ShortPaymasterInput"
      );
      await expect(validate(tx("0x8c5a34"))).to.be.revertedWithCustomError(
        paymaster,
        "ShortPaymasterInput"
      );
    });

    it("refuses a flow other than general", async () => {
      const approvalBased = ethers.id("approvalBased(address,uint256,bytes)").slice(0, 10);
      await expect(validate(tx(approvalBased))).to.be.revertedWithCustomError(
        paymaster,
        "UnsupportedFlow"
      );
    });
  });

  describe("gas cap", () => {
    it("applies a lowered cap to the next transaction", async () => {
      await expect(paymaster.setMaxSponsoredGas(500_000))
        .to.emit(paymaster, "MaxSponsoredGasSet")
        .withArgs(500_000);
      expect(await paymaster.maxSponsoredGas()).to.equal(500_000);

      await expect(validate(tx(generalInput(), 1_000_000n))).to.be.revertedWithCustomError(
        paymaster,
        "GasLimitTooHigh"
      );
      await expect(validate(tx(generalInput(), 500_000n))).to.emit(paymaster, "Sponsored");
    });
  });

  describe("cooldown", () => {
    it("applies a new cooldown immediately", async () => {
      await expect(paymaster.setCooldown(3600)).to.emit(paymaster, "CooldownSet").withArgs(3600);
      expect(await paymaster.cooldown()).to.equal(3600);

      await validate(tx(generalInput()));
      await time.increase(600);
      await expect(validate(tx(generalInput()))).to.be.revertedWithCustomError(
        paymaster,
        "CooldownActive"
      );
    });

    it("disables the cooldown when set to zero", async () => {
      await paymaster.setCooldown(0);
      await validate(tx(generalInput()));
      await expect(validate(tx(generalInput()))).to.emit(paymaster, "Sponsored");
    });
  });

  describe("withdrawals", () => {
    it("withdraws a given amount, then the whole remainder when the amount is 0", async () => {
      const addr = await paymaster.getAddress();
      await expect(paymaster.withdraw(stranger.address, ethers.parseEther("0.25")))
        .to.emit(paymaster, "Withdrawn")
        .withArgs(stranger.address, ethers.parseEther("0.25"));
      expect(await ethers.provider.getBalance(addr)).to.equal(ethers.parseEther("0.75"));

      await paymaster.withdraw(stranger.address, 0);
      expect(await ethers.provider.getBalance(addr)).to.equal(0);
    });

    it("reverts when the recipient cannot accept ETH", async () => {
      // TournamentManager has no receive or fallback function.
      await expect(paymaster.withdraw(target, ethers.parseEther("0.1"))).to.be.revertedWithCustomError(
        paymaster,
        "WithdrawFailed"
      );
    });

    it("reverts when asking for more than the balance", async () => {
      await expect(
        paymaster.withdraw(stranger.address, ethers.parseEther("5"))
      ).to.be.revertedWithCustomError(paymaster, "WithdrawFailed");
    });
  });

  describe("postTransaction", () => {
    const call = (signer: HardhatEthersSigner) =>
      paymaster
        .connect(signer)
        .postTransaction("0x", tx(generalInput()), ethers.ZeroHash, ethers.ZeroHash, 1, 0);

    it("is callable only by the bootloader", async () => {
      await expect(call(stranger)).to.be.revertedWithCustomError(paymaster, "OnlyBootloader");
    });

    it("does nothing when the bootloader calls it", async () => {
      const addr = await paymaster.getAddress();
      const before = await ethers.provider.getBalance(addr);
      await call(bootloader);
      expect(await ethers.provider.getBalance(addr)).to.equal(before);
    });
  });

  describe("owner-only configuration", () => {
    it("refuses everyone else", async () => {
      const p = paymaster.connect(stranger);
      const calls: (() => Promise<unknown>)[] = [
        () => p.setAllowed(target, SEL, 0),
        () => p.setAllowedBatch(target, [SEL], 0),
        () => p.setApprovedAccountCode(ethers.ZeroHash, true),
        () => p.setDailyBudget(0),
        () => p.setNewcomerDailyLimit(0),
        () => p.setOperator(stranger.address, true),
        () => p.setCooldown(0),
        () => p.setMaxSponsoredGas(1),
        () => p.setPaused(true),
        () => p.withdraw(stranger.address, 0),
      ];
      for (const c of calls) {
        await expect(c()).to.be.revertedWithCustomError(paymaster, "OwnableUnauthorizedAccount");
      }
    });
  });
});
