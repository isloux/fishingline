import { expect } from "chai";
import * as hre from "hardhat";
import { ethers } from "ethers";
import { Wallet, Provider, Contract, ContractFactory, utils } from "zksync-ethers";
import { LedgerError, createLedger, submitOrder, verifyTournament } from "../ledger";

/**
 * End-to-end check of gas sponsorship under real native account abstraction.
 *
 * Paymaster.test.ts impersonates the bootloader, so it cannot show that the bootloader
 * accepts the magic value, charges the paymaster, or leaves the sender's balance alone.
 * This file does, by sending real type-113 transactions from wallets that hold no ETH.
 *
 *   npx hardhat node-zksync            # or anvil-zksync, listening on :8011
 *   npx hardhat test test/Sponsored.anvil.test.ts --network anvilZkSync
 *
 * Only this file belongs on that network: the other suites rely on Hardhat Network helpers.
 * Env: RICH_PRIVATE_KEY funds and deploys (default: anvil-zksync's well-known account 0).
 */
const RICH_KEY =
  process.env.RICH_PRIVATE_KEY ??
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const name32 = (s: string) => ethers.encodeBytes32String(s);
const uniq = () => Math.random().toString(36).slice(2, 10);

describe("sponsored transactions (anvil-zksync)", function () {
  this.timeout(60_000);

  let provider: Provider;
  let rich: Wallet;
  let registry: Contract;
  let manager: Contract;
  let paymaster: Contract;
  let paymasterAddr: string;
  let director: Wallet;

  const newWallet = () => new Wallet(ethers.Wallet.createRandom().privateKey, provider);

  // Explicit gas limit, below the paymaster's 3M cap. Without one the node estimates by
  // simulating at maximum gas, and the paymaster's GasLimitTooHigh check rejects that.
  const GAS_LIMIT = 2_500_000n;

  const params = () => ({
    gasPerPubdata: utils.DEFAULT_GAS_PER_PUBDATA_LIMIT,
    paymasterParams: utils.getPaymasterParams(paymasterAddr, {
      type: "General",
      innerInput: new Uint8Array(),
    }),
  });

  /** Calls `fn` on `contract` as `signer`, paid for by the paymaster. */
  async function sponsored(contract: Contract, signer: Wallet, fn: string, ...args: any[]) {
    const tx = await contract.connect(signer).getFunction(fn)(...args, {
      gasLimit: GAS_LIMIT,
      customData: params(),
    });
    return tx.wait();
  }

  /**
   * Asserts the paymaster declines the call, and for the named reason.
   *
   * A declined transaction never reaches a block, so with an explicit gasLimit there is
   * nothing to wait on and the test would hang. Without one, the node estimates gas and
   * surfaces the paymaster's revert by name, but it simulates at maximum gas, which would
   * trip GasLimitTooHigh before any other check. So the cap is lifted for the attempt.
   */
  async function expectDeclined(
    contract: Contract,
    signer: Wallet,
    fn: string,
    args: any[],
    reason: string
  ) {
    await (await paymaster.setMaxSponsoredGas(2n ** 62n)).wait();
    let message: string | undefined;
    try {
      await contract.connect(signer).getFunction(fn)(...args, { customData: params() });
    } catch (e: any) {
      message = String(e?.message ?? e);
    } finally {
      await (await paymaster.setMaxSponsoredGas(3_000_000)).wait();
    }
    expect(message, "transaction should have been declined").to.not.equal(undefined);
    expect(message, `declined, but not for ${reason}`).to.include(reason);
  }

  /**
   * For failures only visible at real send time: gas estimation carries no maxFeePerGas,
   * so the paymaster's fee check sees a required fee of 0 and passes. The node then
   * accepts the transaction and drops it in validation. Nothing reverts back to the
   * caller, so assert the transaction never lands and the sender's nonce never moves.
   */
  async function expectNeverMined(contract: Contract, signer: Wallet, fn: string, args: any[]) {
    const nonceBefore = await provider.getTransactionCount(signer.address);
    let hash: string | undefined;
    try {
      const tx = await contract.connect(signer).getFunction(fn)(...args, {
        gasLimit: GAS_LIMIT,
        customData: params(),
      });
      hash = tx.hash;
    } catch {
      return; // rejected outright at submission, which is also a decline
    }
    await new Promise((r) => setTimeout(r, 8_000));
    expect(await provider.getTransactionReceipt(hash!), "transaction must not be mined").to.equal(null);
    expect(await provider.getTransactionCount(signer.address)).to.equal(nonceBefore);
  }

  before(async function () {
    if (hre.network.name !== "anvilZkSync") {
      this.skip(); // needs native AA; run with --network anvilZkSync
    }
    provider = new Provider((hre.network.config as any).url);
    rich = new Wallet(RICH_KEY, provider);
    director = newWallet();

    const deploy = async (name: string, args: any[]) => {
      const artifact = await hre.artifacts.readArtifact(name);
      const factory = new ContractFactory(artifact.abi, artifact.bytecode, rich);
      const c = await factory.deploy(...args);
      await c.waitForDeployment();
      return new Contract(await c.getAddress(), artifact.abi, rich);
    };

    registry = await deploy("PlayerRegistry", [rich.address]);
    manager = await deploy("TournamentManager", [rich.address, await registry.getAddress()]);
    // Cooldown 0 so the happy-path tests can chain calls; the cooldown test raises it.
    paymaster = await deploy("TournamentPaymaster", [
      rich.address,
      await registry.getAddress(),
      "0",
      "3000000",
      ethers.parseEther("0.1").toString(),
      1000,
    ]);
    paymasterAddr = await paymaster.getAddress();

    const sel = (c: Contract, sig: string) => c.interface.getFunction(sig)!.selector;
    await (
      await paymaster.setAllowedBatch(
        await registry.getAddress(),
        [sel(registry, "claimUsername(bytes32)")],
        1 // Audience.Newcomer
      )
    ).wait();
    await (
      await paymaster.setAllowedBatch(
        await manager.getAddress(),
        [sel(manager, "register(uint32)")],
        2 // Audience.Player
      )
    ).wait();
    await (
      await paymaster.setAllowedBatch(
        await manager.getAddress(),
        [sel(manager, "startTournament(uint32)"), sel(manager, "closeLateReg(uint32)")],
        3 // Audience.Operator
      )
    ).wait();
    await (await rich.sendTransaction({ to: paymasterAddr, value: ethers.parseEther("0.5") })).wait();

    const now = Math.floor(Date.now() / 1000);
    await (await manager.createSeason(now, now + 90 * 24 * 3600)).wait();
    await (await manager.createTournament(0, director.address)).wait();
  });

  // Each test starts from the same paymaster config.
  beforeEach(async () => {
    await (await paymaster.setCooldown(0)).wait();
    await (await paymaster.setMaxSponsoredGas(3_000_000)).wait();
    if (await paymaster.paused()) await (await paymaster.setPaused(false)).wait();
  });

  it("registers a player who holds no ETH, and the paymaster pays", async () => {
    const player = newWallet();
    expect(await provider.getBalance(player.address)).to.equal(0n);
    const before = await provider.getBalance(paymasterAddr);

    await sponsored(registry, player, "claimUsername", name32(`p${uniq()}`));
    await sponsored(manager, player, "register", 0);

    expect(await provider.getBalance(player.address), "player still has no ETH").to.equal(0n);
    expect(await provider.getBalance(paymasterAddr)).to.be.lessThan(before);

    const id = await registry.userIdOf(player.address);
    const [found] = await manager.activeEntryOf(0, id);
    expect(found).to.equal(true);
  });

  it("emits Sponsored with the real sender, target and selector", async () => {
    const player = newWallet();
    const rcpt = await sponsored(registry, player, "claimUsername", name32(`p${uniq()}`));

    const logs = rcpt.logs
      .filter((l: any) => l.address.toLowerCase() === paymasterAddr.toLowerCase())
      .map((l: any) => paymaster.interface.parseLog(l))
      .filter((l: any) => l?.name === "Sponsored");

    expect(logs).to.have.length(1);
    expect(logs[0].args.sender).to.equal(player.address);
    expect(logs[0].args.target).to.equal(await registry.getAddress());
    expect(logs[0].args.selector).to.equal(registry.interface.getFunction("claimUsername(bytes32)")!.selector);
    expect(logs[0].args.cost).to.be.greaterThan(0n);
  });

  it("declines a call that is not on the allowlist", async () => {
    const player = newWallet();
    const before = await provider.getBalance(paymasterAddr);

    // closeSeason is owner-only and deliberately not allowlisted.
    await expectDeclined(manager, player, "closeSeason", [0], "CallNotAllowed");

    expect(await provider.getBalance(paymasterAddr)).to.equal(before);
    expect((await manager.seasons(0)).open).to.equal(true);
  });

  it("enforces the per-sender cooldown, and lifts it when it is lowered", async () => {
    const player = newWallet();
    await (await paymaster.setCooldown(3600)).wait();

    // The cooldown is per call, so a newcomer registers straight after claiming a name.
    await sponsored(registry, player, "claimUsername", name32(`p${uniq()}`));
    await sponsored(manager, player, "register", 0);
    await expectDeclined(manager, player, "register", [0], "CooldownActive");

    // Lowered, the paymaster lets it through to the contract, which refuses the re-entry.
    await (await paymaster.setCooldown(0)).wait();
    await expectDeclined(manager, player, "register", [0], "AlreadyEntered");
  });

  it("lets an operator send back-to-back calls despite the cooldown", async () => {
    await (await paymaster.setCooldown(3600)).wait();
    await (await paymaster.setOperator(director.address, true)).wait();
    expect(await provider.getBalance(director.address)).to.equal(0n);

    const second = await manager.tournamentCount();
    await (await manager.createTournament(0, director.address)).wait();
    await sponsored(manager, director, "startTournament", 0);
    await sponsored(manager, director, "startTournament", second);
    await sponsored(manager, director, "closeLateReg", 0);

    expect((await manager.tournaments(0)).lateRegOpen).to.equal(false);
    await (await paymaster.setOperator(director.address, false)).wait();
  });

  it("sponsors director calls for operators only", async () => {
    await expectDeclined(manager, newWallet(), "startTournament", [0], "OperatorOnly");
  });

  it("sponsors player calls for registered players only", async () => {
    await expectDeclined(manager, newWallet(), "register", [0], "PlayerOnly");
  });

  it("measures the daily budget by what was really spent, refunds included", async () => {
    await (await paymaster.setDailyBudget(ethers.parseEther("0.1"))).wait();
    await sponsored(registry, newWallet(), "claimUsername", name32(`p${uniq()}`));
    const floor = await paymaster.spendFloor();
    const before = await provider.getBalance(paymasterAddr);
    await sponsored(registry, newWallet(), "claimUsername", name32(`p${uniq()}`));

    // Refunds must not count as top-ups, which would move the floor.
    expect(await paymaster.spendFloor()).to.equal(floor);
    const spent = before - (await provider.getBalance(paymasterAddr));
    expect(spent).to.be.greaterThan(0n);
    expect(before - floor).to.be.lessThanOrEqual(ethers.parseEther("0.1"));
  });

  it("declines everything while paused", async () => {
    const player = newWallet();
    await (await paymaster.setPaused(true)).wait();
    await expectDeclined(registry, player, "claimUsername", [name32(`p${uniq()}`)], "PaymasterPaused");

    await (await paymaster.setPaused(false)).wait();
    await sponsored(registry, player, "claimUsername", name32(`p${uniq()}`));
  });

  it("declines when the paymaster cannot cover the fee", async () => {
    const player = newWallet();
    const bal = await provider.getBalance(paymasterAddr);
    await (await paymaster.withdraw(rich.address, 0)).wait();
    try {
      await expectNeverMined(registry, player, "claimUsername", [name32(`p${uniq()}`)]);
    } finally {
      await (await rich.sendTransaction({ to: paymasterAddr, value: bal })).wait();
    }
  });

  it("plays a whole tournament through ContractLedger, with only the superuser paying", async () => {
    await (
      await paymaster.setAllowedBatch(
        await manager.getAddress(),
        ["withdraw"].map((fn) => manager.interface.getFunction(fn)!.selector),
        2 // Audience.Player
      )
    ).wait();
    await (
      await paymaster.setAllowedBatch(
        await manager.getAddress(),
        ["markNoShow", "eliminate", "undoElimination", "finish", "cancelTournament"].map(
          (fn) => manager.interface.getFunction(fn)!.selector
        ),
        3 // Audience.Operator
      )
    ).wait();
    await (await paymaster.setOperator(director.address, true)).wait();
    const config = {
      backend: "zksync" as const,
      contracts: {
        PlayerRegistry: await registry.getAddress(),
        TournamentManager: await manager.getAddress(),
        TournamentPaymaster: paymasterAddr,
      },
    };
    const ledgerOf = (signer?: Wallet) => {
      const l = createLedger(config, { provider, signer });
      if (l.kind !== "zksync") throw new Error("wrong backend");
      return l;
    };
    const superuser = ledgerOf(rich);
    const boss = ledgerOf(director);
    const t = await superuser.createTournament(0, director.address);

    const wallets = Array.from({ length: 5 }, newWallet);
    const people = wallets.map(ledgerOf);
    // A paymaster that will not pay is reported by name, and nothing is sent.
    await (await paymaster.setPaused(true)).wait();
    expect((await people[0].claimUsername(`p-${uniq()}`).catch((e) => e)).code).to.equal("PaymasterPaused");
    await (await paymaster.setPaused(false)).wait();
    for (const p of people) {
      await p.claimUsername(`p-${uniq()}`);
      await p.register(t);
    }
    await people[4].withdraw(t);
    await boss.startTournament(t);
    await boss.markNoShow(t, [3]);
    await boss.closeLateReg(t);
    await submitOrder(boss, t, [{ entryIdx: 1, by: 0 }]);
    await boss.undoElimination(t); // the director had the wrong player
    await submitOrder(boss, t, [{ entryIdx: 2, by: 0 }, { entryIdx: 0, by: 1 }]);

    // A refused call is named, and never sent.
    const nonce = await provider.getTransactionCount(wallets[0].address);
    const refusal = await people[0].register(t).catch((e) => e);
    expect(refusal).to.be.instanceOf(LedgerError);
    expect(refusal.code).to.equal("LateRegHasClosed");
    expect(await provider.getTransactionCount(wallets[0].address)).to.equal(nonce);

    await boss.finish(t, ethers.ZeroHash);
    await superuser.lockResults(t);
    const doomed = await superuser.createTournament(0, director.address);
    await boss.cancelTournament(doomed, "venue closed");

    const v = await verifyTournament(ledgerOf(), t);
    expect(v.problems).to.deep.equal([]);
    expect(v.standings.map((s) => s.place)).to.deep.equal([2, 1, 3, 0, 0]);
    for (const w of [...wallets, director]) expect(await provider.getBalance(w.address)).to.equal(0n);
  });
});
