import { expect } from "chai";
import { ethers } from "hardhat";
import { time, impersonateAccount, setBalance } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { TournamentPaymaster } from "../typechain-types";

/**
 * The paymaster's validation path normally runs only under the Era bootloader. Here the
 * bootloader address is impersonated so the real logic — allowlist, cooldown, gas cap,
 * fee transfer — is exercised on plain Hardhat Network. What this cannot cover is the
 * bootloader's own handling of the returned magic and context; that needs anvil-zksync.
 */
const BOOTLOADER = "0x0000000000000000000000000000000000008001";
const GENERAL_FLOW = ethers.id("general(bytes)").slice(0, 10);
const COOLDOWN = 60;
const MAX_GAS = 3_000_000n;

/** Builds the Transaction tuple the bootloader passes to a paymaster. */
function tx(opts: {
  from: string;
  to: string;
  data: string;
  gasLimit?: bigint;
  maxFeePerGas?: bigint;
  paymasterInput?: string;
}) {
  return {
    txType: 113n,
    from: BigInt(opts.from),
    to: BigInt(opts.to),
    gasLimit: opts.gasLimit ?? 1_000_000n,
    gasPerPubdataByteLimit: 800n,
    maxFeePerGas: opts.maxFeePerGas ?? 250_000_000n,
    maxPriorityFeePerGas: 0n,
    paymaster: 0n,
    nonce: 0n,
    value: 0n,
    reserved: [0n, 0n, 0n, 0n] as [bigint, bigint, bigint, bigint],
    data: opts.data,
    signature: "0x",
    factoryDeps: [] as string[],
    paymasterInput:
      opts.paymasterInput ??
      GENERAL_FLOW + ethers.AbiCoder.defaultAbiCoder().encode(["bytes"], ["0x"]).slice(2),
    reservedDynamic: "0x",
  };
}

const [CLOSED, PLAYER] = [0, 2]; // TournamentPaymaster.Audience

describe("TournamentPaymaster", () => {
  let paymaster: TournamentPaymaster;
  let owner: HardhatEthersSigner;
  let player: HardhatEthersSigner;
  let director: HardhatEthersSigner;
  let bootloader: HardhatEthersSigner;
  let managerAddr: string;
  let registerData: string;

  beforeEach(async () => {
    [owner, player, director] = await ethers.getSigners();

    const registry = await (
      await ethers.getContractFactory("PlayerRegistry")
    ).deploy(owner.address);
    const manager = await (
      await ethers.getContractFactory("TournamentManager")
    ).deploy(owner.address, await registry.getAddress());
    managerAddr = await manager.getAddress();
    registerData = manager.interface.encodeFunctionData("register", [0]);

    paymaster = await (
      await ethers.getContractFactory("TournamentPaymaster")
    ).deploy(owner.address, await registry.getAddress(), COOLDOWN, MAX_GAS, ethers.parseEther("10"), 10);

    await registry.connect(player).claimUsername(ethers.encodeBytes32String("player"));
    await registry.connect(director).claimUsername(ethers.encodeBytes32String("director"));
    await paymaster.setAllowed(managerAddr, manager.interface.getFunction("register").selector, PLAYER);
    await owner.sendTransaction({
      to: await paymaster.getAddress(),
      value: ethers.parseEther("1"),
    });

    await impersonateAccount(BOOTLOADER);
    await setBalance(BOOTLOADER, ethers.parseEther("1"));
    bootloader = await ethers.getSigner(BOOTLOADER);
  });

  const validate = (signer: HardhatEthersSigner, t: ReturnType<typeof tx>) =>
    paymaster
      .connect(signer)
      .validateAndPayForPaymasterTransaction(ethers.ZeroHash, ethers.ZeroHash, t);

  describe("validation", () => {
    it("sponsors an allowlisted call and pays the bootloader", async () => {
      const t = tx({ from: player.address, to: managerAddr, data: registerData });
      const cost = t.gasLimit * t.maxFeePerGas;
      const before = await ethers.provider.getBalance(await paymaster.getAddress());

      await expect(validate(bootloader, t))
        .to.emit(paymaster, "Sponsored")
        .withArgs(player.address, managerAddr, registerData.slice(0, 10), cost);

      expect(
        before - (await ethers.provider.getBalance(await paymaster.getAddress()))
      ).to.equal(cost);
    });

    it("returns the success magic", async () => {
      const t = tx({ from: player.address, to: managerAddr, data: registerData });
      const [magic] = await paymaster
        .connect(bootloader)
        .validateAndPayForPaymasterTransaction.staticCall(
          ethers.ZeroHash,
          ethers.ZeroHash,
          t
        );
      expect(magic).to.equal(
        paymaster.interface.getFunction(
          "validateAndPayForPaymasterTransaction"
        )!.selector
      );
    });

    it("is callable only by the bootloader", async () => {
      const t = tx({ from: player.address, to: managerAddr, data: registerData });
      await expect(validate(player, t)).to.be.revertedWithCustomError(
        paymaster,
        "OnlyBootloader"
      );
    });

    it("refuses a selector that is not allowlisted", async () => {
      const t = tx({
        from: player.address,
        to: managerAddr,
        data: "0xdeadbeef",
      });
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "CallNotAllowed"
      );
    });

    it("refuses an allowlisted selector on a different contract", async () => {
      const t = tx({
        from: player.address,
        to: player.address,
        data: registerData,
      });
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "CallNotAllowed"
      );
    });

    it("refuses calldata too short to carry a selector", async () => {
      const t = tx({ from: player.address, to: managerAddr, data: "0x1234" });
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "CallNotAllowed"
      );
    });

    it("refuses a non-general paymaster flow", async () => {
      const t = tx({
        from: player.address,
        to: managerAddr,
        data: registerData,
        paymasterInput: "0xaabbccdd",
      });
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "UnsupportedFlow"
      );
    });

    it("refuses a gas limit above the ceiling", async () => {
      const t = tx({
        from: player.address,
        to: managerAddr,
        data: registerData,
        gasLimit: MAX_GAS + 1n,
      });
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "GasLimitTooHigh"
      );
    });

    it("refuses when the balance cannot cover the fee", async () => {
      await paymaster.withdraw(owner.address, 0);
      const t = tx({ from: player.address, to: managerAddr, data: registerData });
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "InsufficientBalance"
      );
    });

    it("refuses while paused", async () => {
      await paymaster.setPaused(true);
      const t = tx({ from: player.address, to: managerAddr, data: registerData });
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "PaymasterPaused"
      );
    });
  });

  describe("cooldown", () => {
    it("blocks a second call from the same sender inside the window", async () => {
      const t = tx({ from: player.address, to: managerAddr, data: registerData });
      await validate(bootloader, t);
      await expect(validate(bootloader, t)).to.be.revertedWithCustomError(
        paymaster,
        "CooldownActive"
      );
    });

    it("allows it again after the window", async () => {
      const t = tx({ from: player.address, to: managerAddr, data: registerData });
      await validate(bootloader, t);
      await time.increase(COOLDOWN + 1);
      await expect(validate(bootloader, t)).to.emit(paymaster, "Sponsored");
    });

    it("does not block a different sender", async () => {
      await validate(
        bootloader,
        tx({ from: player.address, to: managerAddr, data: registerData })
      );
      await expect(
        validate(
          bootloader,
          tx({ from: director.address, to: managerAddr, data: registerData })
        )
      ).to.emit(paymaster, "Sponsored");
    });

    it("exempts operators, so a director can send a burst", async () => {
      await paymaster.setOperator(director.address, true);
      const t = tx({ from: director.address, to: managerAddr, data: registerData });

      for (let i = 0; i < 5; i++) {
        await expect(validate(bootloader, t)).to.emit(paymaster, "Sponsored");
      }
    });
  });

  describe("admin", () => {
    it("restricts configuration to the owner", async () => {
      for (const call of [
        paymaster.connect(player).setAllowed(managerAddr, "0x12345678", PLAYER),
        paymaster.connect(player).setOperator(director.address, true),
        paymaster.connect(player).setCooldown(1),
        paymaster.connect(player).setMaxSponsoredGas(1),
        paymaster.connect(player).setPaused(true),
        paymaster.connect(player).withdraw(player.address, 0),
      ]) {
        await expect(call).to.be.revertedWithCustomError(
          paymaster,
          "OwnableUnauthorizedAccount"
        );
      }
    });

    it("withdraws the whole balance when amount is zero", async () => {
      const addr = await paymaster.getAddress();
      const balance = await ethers.provider.getBalance(addr);
      expect(balance).to.be.greaterThan(0n);

      await expect(paymaster.withdraw(director.address, 0)).to.changeEtherBalance(
        director,
        balance
      );
      expect(await ethers.provider.getBalance(addr)).to.equal(0n);
    });

    it("opens several selectors in one call", async () => {
      const sels = ["0x11111111", "0x22222222", "0x33333333"];
      await paymaster.setAllowedBatch(managerAddr, sels, PLAYER);
      for (const s of sels) {
        expect(await paymaster.audienceOf(managerAddr, s)).to.equal(PLAYER);
      }
      await paymaster.setAllowedBatch(managerAddr, sels, CLOSED);
      expect(await paymaster.audienceOf(managerAddr, sels[0])).to.equal(CLOSED);
    });

    it("accepts funding and reports it", async () => {
      await expect(
        owner.sendTransaction({
          to: await paymaster.getAddress(),
          value: ethers.parseEther("0.5"),
        })
      ).to.emit(paymaster, "Funded");
    });
  });
});
