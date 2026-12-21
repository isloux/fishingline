import { expect } from "chai";
import { ethers } from "hardhat";
import { impersonateAccount, setBalance, setCode, time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PlayerRegistry, TournamentManager, TournamentPaymaster } from "../typechain-types";
import { foldOrder } from "../ledger/hash";
import { NO_ELIMINATOR, ZERO_HASH } from "../ledger/types";

const DAY = 24 * 60 * 60;
const BOOTLOADER = "0x0000000000000000000000000000000000008001";
const [CLOSED, NEWCOMER, PLAYER, OPERATOR] = [0, 1, 2, 3]; // TournamentPaymaster.Audience
const name32 = (s: string) => ethers.encodeBytes32String(s);
const ko = (entryIdx: number, by: number = NO_ELIMINATOR) => ({ entryIdx, by });

/** One group per issue of the first code review. */
describe("review fixes", () => {
  let registry: PlayerRegistry;
  let manager: TournamentManager;
  let superuser: HardhatEthersSigner;
  let director: HardhatEthersSigner;
  let players: HardhatEthersSigner[];
  let endsAt: number;

  beforeEach(async () => {
    const signers = await ethers.getSigners();
    [superuser, director] = signers;
    players = signers.slice(2);
    registry = await (await ethers.getContractFactory("PlayerRegistry")).deploy(superuser.address);
    manager = await (
      await ethers.getContractFactory("TournamentManager")
    ).deploy(superuser.address, await registry.getAddress());
    const now = await time.latest();
    endsAt = now + 30 * DAY;
    await manager.createSeason(now, endsAt);
    await manager.createTournament(0, director.address);
  });

  async function field(n: number) {
    for (let i = 0; i < n; i++) {
      await registry.connect(players[i]).claimUsername(name32(`p-${i}`));
      await manager.connect(players[i]).register(0);
    }
  }

  describe("paymaster limits", () => {
    let paymaster: TournamentPaymaster;
    let bootloader: HardhatEthersSigner;
    let managerAddr: string;
    let registryAddr: string;

    const FEE = 250_000_000n;
    const GAS = 1_000_000n;
    const COST = FEE * GAS;

    const call = (from: string, to: string, data: string) =>
      paymaster.connect(bootloader).validateAndPayForPaymasterTransaction(ethers.ZeroHash, ethers.ZeroHash, {
        txType: 113n,
        from: BigInt(from),
        to: BigInt(to),
        gasLimit: GAS,
        gasPerPubdataByteLimit: 800n,
        maxFeePerGas: FEE,
        maxPriorityFeePerGas: 0n,
        paymaster: 0n,
        nonce: 0n,
        value: 0n,
        reserved: [0n, 0n, 0n, 0n],
        data,
        signature: "0x",
        factoryDeps: [],
        paymasterInput: ethers.id("general(bytes)").slice(0, 10),
        reservedDynamic: "0x",
      });
    const selector = (fn: "register" | "withdraw" | "startTournament") => manager.interface.getFunction(fn).selector;
    const claim = () => registry.interface.getFunction("claimUsername").selector;
    const register = (from: HardhatEthersSigner) => call(from.address, managerAddr, selector("register"));
    const balance = async () => ethers.provider.getBalance(await paymaster.getAddress());

    beforeEach(async () => {
      registryAddr = await registry.getAddress();
      managerAddr = await manager.getAddress();
      paymaster = await (
        await ethers.getContractFactory("TournamentPaymaster")
      ).deploy(superuser.address, registryAddr, 60, 3_000_000, COST * 3n, 2);
      await paymaster.setAllowed(registryAddr, claim(), NEWCOMER);
      await paymaster.setAllowedBatch(managerAddr, [selector("register"), selector("withdraw")], PLAYER);
      await paymaster.setAllowed(managerAddr, selector("startTournament"), OPERATOR);
      await superuser.sendTransaction({ to: await paymaster.getAddress(), value: ethers.parseEther("1") });
      await field(6);
      await impersonateAccount(BOOTLOADER);
      await setBalance(BOOTLOADER, ethers.parseEther("1"));
      bootloader = await ethers.getSigner(BOOTLOADER);
    });

    it("sponsors player calls only for active players", async () => {
      await expect(register(players[20])).to.be.revertedWithCustomError(paymaster, "PlayerOnly");
      await registry.setActive(await registry.userIdOf(players[0].address), false);
      await expect(register(players[0])).to.be.revertedWithCustomError(paymaster, "PlayerOnly");
      await expect(register(players[1])).to.emit(paymaster, "Sponsored");
    });

    it("sponsors director calls only for operators", async () => {
      const start = () => call(players[0].address, managerAddr, selector("startTournament"));
      await expect(start()).to.be.revertedWithCustomError(paymaster, "OperatorOnly");
      await paymaster.setOperator(players[0].address, true);
      await expect(start()).to.emit(paymaster, "Sponsored");
    });

    it("refuses accounts with their own code unless that code is approved", async () => {
      await setCode(players[0].address, "0x60006000");
      await expect(register(players[0])).to.be.revertedWithCustomError(paymaster, "AccountNotSupported");
      await paymaster.setApprovedAccountCode(ethers.keccak256("0x60006000"), true);
      await expect(register(players[0])).to.emit(paymaster, "Sponsored");
      await setCode(players[0].address, "0x"); // the chain is shared between tests
    });

    it("stops at the daily budget, which a top-up does not raise, until the next day", async () => {
      for (const i of [0, 1, 2]) await register(players[i]);
      await expect(register(players[3])).to.be.revertedWithCustomError(paymaster, "BudgetExhausted");
      await superuser.sendTransaction({ to: await paymaster.getAddress(), value: ethers.parseEther("1") });
      await expect(register(players[3])).to.be.revertedWithCustomError(paymaster, "BudgetExhausted");
      await time.increase(DAY);
      await expect(register(players[3])).to.emit(paymaster, "Sponsored");
    });

    it("counts what was spent, so refunds give budget back", async () => {
      for (const i of [0, 1, 2]) await register(players[i]);
      // What the bootloader does with unused gas.
      await setBalance(await paymaster.getAddress(), (await balance()) + COST);
      await expect(register(players[3])).to.emit(paymaster, "Sponsored");
    });

    it("lets the owner reset the budget, and withdraw without consuming it", async () => {
      for (const i of [0, 1, 2]) await register(players[i]);
      await paymaster.setDailyBudget(COST);
      await paymaster.withdraw(superuser.address, ethers.parseEther("0.5"));
      await expect(register(players[3])).to.emit(paymaster, "Sponsored");
      await expect(register(players[4])).to.be.revertedWithCustomError(paymaster, "BudgetExhausted");
    });

    it("keeps what is left of the budget through a full withdrawal and a new top-up", async () => {
      await register(players[0]);
      await paymaster.withdraw(superuser.address, 0);
      await superuser.sendTransaction({ to: await paymaster.getAddress(), value: ethers.parseEther("2") });
      await register(players[1]);
      await register(players[2]);
      await expect(register(players[3])).to.be.revertedWithCustomError(paymaster, "BudgetExhausted");
    });

    it("sponsors a limited number of newcomers a day", async () => {
      const newcomer = (i: number) => call(players[i].address, registryAddr, claim());
      await newcomer(20);
      await newcomer(21);
      await expect(newcomer(22)).to.be.revertedWithCustomError(paymaster, "NewcomerLimitReached");
      await time.increase(DAY);
      await expect(newcomer(22)).to.emit(paymaster, "Sponsored");
      await paymaster.setNewcomerDailyLimit(0);
      await expect(newcomer(23)).to.be.revertedWithCustomError(paymaster, "NewcomerLimitReached");
    });

    it("keeps a separate cooldown for each call, so a new player is not held up", async () => {
      await call(players[0].address, registryAddr, claim());
      await expect(register(players[0])).to.emit(paymaster, "Sponsored");
      await expect(register(players[0])).to.be.revertedWithCustomError(paymaster, "CooldownActive");
    });

    it("says beforehand why it would refuse", async () => {
      const reason = (i: number) => paymaster.refusalFor(players[i].address, managerAddr, selector("register"));
      const why = async (i: number) => paymaster.interface.parseError(await reason(i))?.name;
      expect(await reason(0)).to.equal("0x00000000");
      expect(await why(20)).to.equal("PlayerOnly");
      await paymaster.setPaused(true);
      expect(await why(0)).to.equal("PaymasterPaused");
      await paymaster.setPaused(false);
      await paymaster.setAllowed(managerAddr, selector("register"), CLOSED);
      expect(await why(0)).to.equal("CallNotAllowed");
    });
  });

  describe("usernames", () => {
    const claim = (name: string) => registry.connect(players[0]).claimUsername(name);

    it("accepts 3 to 31 letters, digits, underscore, dot and hyphen", async () => {
      await claim(name32("a.B"));
      await registry.connect(players[1]).claimUsername(name32("Z9_-".repeat(7) + "abc"));
    });

    it("refuses anything that could look like another name", async () => {
      for (const bad of [
        name32("ab"),
        name32("zoe "),
        name32("zo\u00e9"),
        name32("a+b"),
        ethers.zeroPadBytes("0x7a6f650001", 32), // "zoe", NUL, then a hidden byte
        ethers.zeroPadBytes("0x007a6f65", 32),
        "0x" + "61".repeat(32),
      ]) {
        await expect(claim(bad), bad).to.be.revertedWithCustomError(registry, "InvalidUsername");
      }
    });
  });

  describe("one entry per player", () => {
    it("gives a returning player their entry back", async () => {
      await field(2);
      for (let i = 0; i < 5; i++) {
        await manager.connect(players[0]).withdraw(0);
        await expect(manager.connect(players[0]).withdraw(0)).to.be.revertedWithCustomError(manager, "NoActiveEntry");
        await manager.connect(players[0]).register(0);
      }
      expect(await manager.entryCount(0)).to.equal(2);
      expect((await manager.tournaments(0)).confirmedCount).to.equal(2);
    });
  });

  describe("undoing a bust", () => {
    beforeEach(async () => {
      await field(4);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).closeLateReg(0);
    });

    const undo = (idx: number, before: string, who = director) =>
      manager.connect(who).undoElimination(0, idx, before);

    it("restores the order hash, the entry and the count, and play goes on", async () => {
      await manager.connect(director).eliminate(0, [ko(3, 0)]);
      const before = (await manager.tournaments(0)).orderHash;
      await manager.connect(director).eliminate(0, [ko(2, 1)]);

      await expect(undo(2, before)).to.emit(manager, "EliminationUndone");
      const tn = await manager.tournaments(0);
      expect(tn.orderHash).to.equal(before);
      expect(tn.eliminatedCount).to.equal(1);
      const e = await manager.entryAt(0, 2);
      expect([e.status, e.elimPosPlus1, e.eliminatedBy]).to.deep.equal([1n, 0n, BigInt(NO_ELIMINATOR)]);
      expect((await manager.entryAt(0, 1)).knockouts).to.equal(0);

      await manager.connect(director).eliminate(0, [ko(1), ko(2)]);
      await manager.connect(director).finish(0, ZERO_HASH);
      expect((await manager.tournaments(0)).orderHash).to.equal(foldOrder([ko(3, 0), ko(1), ko(2)]));
      expect(await manager.placeOf(0, 0)).to.equal(1);
    });

    it("takes back only the latest, only with the right history", async () => {
      await manager.connect(director).eliminate(0, [ko(3), ko(2)]);
      await expect(undo(3, ZERO_HASH)).to.be.revertedWithCustomError(manager, "NotLatestElimination");
      await expect(undo(2, ZERO_HASH)).to.be.revertedWithCustomError(manager, "BadPreviousHash");
      await expect(undo(2, ZERO_HASH, players[0])).to.be.revertedWithCustomError(manager, "NotDirector");
      await undo(2, foldOrder([ko(3)]));
      await undo(3, ZERO_HASH);
      await expect(undo(3, ZERO_HASH)).to.be.revertedWithCustomError(manager, "NothingToUndo");
    });

    it("is impossible after finish()", async () => {
      await manager.connect(director).eliminate(0, [ko(3), ko(2), ko(1)]);
      await manager.connect(director).finish(0, ZERO_HASH);
      await expect(undo(1, foldOrder([ko(3), ko(2)]))).to.be.revertedWithCustomError(manager, "WrongStatus");
    });
  });

  describe("season end", () => {
    it("stops tournaments from being created or started afterwards", async () => {
      await time.increaseTo(endsAt + 1);
      await expect(manager.createTournament(0, director.address)).to.be.revertedWithCustomError(manager, "SeasonEnded");
      await expect(manager.connect(director).startTournament(0)).to.be.revertedWithCustomError(manager, "SeasonEnded");
    });
  });

  describe("credited eliminators", () => {
    it("cannot be removed as no-shows, unless the bust is undone", async () => {
      await field(4);
      await manager.connect(director).startTournament(0);
      await manager.connect(director).eliminate(0, [ko(3, 2)]);
      await expect(manager.connect(director).markNoShow(0, [2])).to.be.revertedWithCustomError(manager, "HasKnockouts");
      await manager.connect(director).undoElimination(0, 3, ZERO_HASH);
      await manager.connect(director).markNoShow(0, [2]);
    });
  });
});
