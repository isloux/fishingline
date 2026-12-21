import { expect } from "chai";
import { ethers } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PlayerRegistry } from "../typechain-types";

const name32 = (s: string) => ethers.encodeBytes32String(s);

describe("PlayerRegistry", () => {
  let registry: PlayerRegistry;
  let owner: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;

  beforeEach(async () => {
    [owner, alice, bob, carol] = await ethers.getSigners();
    registry = await (
      await ethers.getContractFactory("PlayerRegistry")
    ).deploy(owner.address);
  });

  describe("claiming a username", () => {
    it("links the username to the calling account", async () => {
      const expectedId = await registry.userIdFor(name32("Chipleader"));

      await expect(registry.connect(alice).claimUsername(name32("Chipleader")))
        .to.emit(registry, "PlayerRegistered")
        .withArgs(expectedId, alice.address, name32("Chipleader"));

      expect(await registry.userIdOf(alice.address)).to.equal(expectedId);
      expect(await registry.accountOf(expectedId)).to.equal(alice.address);
      expect(await registry.isRegistered(expectedId)).to.equal(true);
      expect(await registry.isActive(expectedId)).to.equal(true);
    });

    it("preserves the original casing as the display name", async () => {
      await registry.connect(alice).claimUsername(name32("ChipLeader"));
      const id = await registry.userIdOf(alice.address);
      const player = await registry.playerOf(id);

      expect(player.displayName).to.equal(name32("ChipLeader"));
      expect(ethers.decodeBytes32String(player.displayName)).to.equal(
        "ChipLeader"
      );
    });

    it("rejects an empty username", async () => {
      await expect(
        registry.connect(alice).claimUsername(ethers.ZeroHash)
      ).to.be.revertedWithCustomError(registry, "EmptyUsername");
    });

    it("rejects a username already taken", async () => {
      await registry.connect(alice).claimUsername(name32("Chipleader"));
      await expect(
        registry.connect(bob).claimUsername(name32("Chipleader"))
      ).to.be.revertedWithCustomError(registry, "UsernameTaken");
    });

    it("treats usernames as case-insensitive for uniqueness", async () => {
      await registry.connect(alice).claimUsername(name32("ChipLeader"));

      for (const variant of ["chipleader", "CHIPLEADER", "cHiPlEaDeR"]) {
        await expect(
          registry.connect(bob).claimUsername(name32(variant))
        ).to.be.revertedWithCustomError(registry, "UsernameTaken");
      }
    });

    it("derives the same userId for every casing of a name", async () => {
      const a = await registry.userIdFor(name32("ChipLeader"));
      const b = await registry.userIdFor(name32("chipleader"));
      const c = await registry.userIdFor(name32("CHIPLEADER"));

      expect(a).to.equal(b);
      expect(b).to.equal(c);
    });

    it("leaves digits and symbols untouched when normalizing", async () => {
      await registry.connect(alice).claimUsername(name32("Seat_9-Pro"));
      const id = await registry.userIdOf(alice.address);
      expect(await registry.userIdFor(name32("seat_9-pro"))).to.equal(id);
      // A different symbol is a genuinely different name.
      expect(await registry.userIdFor(name32("seat_9+pro"))).to.not.equal(id);
    });

    it("rejects a second claim from an account that already has one", async () => {
      await registry.connect(alice).claimUsername(name32("Chipleader"));
      await expect(
        registry.connect(alice).claimUsername(name32("Bustout"))
      ).to.be.revertedWithCustomError(registry, "AccountAlreadyLinked");
    });

    it("keeps distinct players separate", async () => {
      await registry.connect(alice).claimUsername(name32("Alice"));
      await registry.connect(bob).claimUsername(name32("Bob"));

      const aliceId = await registry.userIdOf(alice.address);
      const bobId = await registry.userIdOf(bob.address);

      expect(aliceId).to.not.equal(bobId);
      expect(await registry.accountOf(aliceId)).to.equal(alice.address);
      expect(await registry.accountOf(bobId)).to.equal(bob.address);
    });
  });

  describe("account recovery", () => {
    let aliceId: string;

    beforeEach(async () => {
      await registry.connect(alice).claimUsername(name32("Chipleader"));
      aliceId = await registry.userIdOf(alice.address);
    });

    it("moves the identity to a new account and keeps the userId", async () => {
      await expect(
        registry.recoverAccount(aliceId, carol.address, "lost phone, ID checked")
      )
        .to.emit(registry, "PlayerRecovered")
        .withArgs(aliceId, alice.address, carol.address, "lost phone, ID checked");

      // The whole point: the identity is stable, only the controlling account moved.
      expect(await registry.userIdOf(carol.address)).to.equal(aliceId);
      expect(await registry.accountOf(aliceId)).to.equal(carol.address);
      expect(await registry.userIdFor(name32("Chipleader"))).to.equal(aliceId);
    });

    it("unlinks the previous account", async () => {
      await registry.recoverAccount(aliceId, carol.address, "lost phone");
      expect(await registry.userIdOf(alice.address)).to.equal(ethers.ZeroHash);
    });

    it("frees the old account to claim a fresh username", async () => {
      await registry.recoverAccount(aliceId, carol.address, "lost phone");
      await expect(registry.connect(alice).claimUsername(name32("Rebuy"))).to
        .not.be.reverted;
    });

    it("does not free the username itself", async () => {
      await registry.recoverAccount(aliceId, carol.address, "lost phone");
      await expect(
        registry.connect(bob).claimUsername(name32("Chipleader"))
      ).to.be.revertedWithCustomError(registry, "UsernameTaken");
    });

    it("is refused to anyone but the owner", async () => {
      await expect(
        registry.connect(bob).recoverAccount(aliceId, carol.address, "nice try")
      ).to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount");
    });

    it("rejects an unknown player", async () => {
      const ghost = await registry.userIdFor(name32("NeverExisted"));
      await expect(
        registry.recoverAccount(ghost, carol.address, "who?")
      ).to.be.revertedWithCustomError(registry, "UnknownPlayer");
    });

    it("rejects the zero address", async () => {
      await expect(
        registry.recoverAccount(aliceId, ethers.ZeroAddress, "oops")
      ).to.be.revertedWithCustomError(registry, "ZeroAccount");
    });

    it("rejects an account that already holds an identity", async () => {
      await registry.connect(bob).claimUsername(name32("Bob"));
      await expect(
        registry.recoverAccount(aliceId, bob.address, "collision")
      ).to.be.revertedWithCustomError(registry, "AccountAlreadyLinked");
    });
  });

  describe("activation", () => {
    let aliceId: string;

    beforeEach(async () => {
      await registry.connect(alice).claimUsername(name32("Chipleader"));
      aliceId = await registry.userIdOf(alice.address);
    });

    it("deactivates and reactivates a player", async () => {
      await expect(registry.setActive(aliceId, false))
        .to.emit(registry, "PlayerDeactivated")
        .withArgs(aliceId);
      expect(await registry.isActive(aliceId)).to.equal(false);

      await expect(registry.setActive(aliceId, true))
        .to.emit(registry, "PlayerReactivated")
        .withArgs(aliceId);
      expect(await registry.isActive(aliceId)).to.equal(true);
    });

    it("is refused to anyone but the owner", async () => {
      await expect(
        registry.connect(alice).setActive(aliceId, false)
      ).to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount");
    });

    it("rejects an unknown player", async () => {
      const ghost = await registry.userIdFor(name32("NeverExisted"));
      await expect(
        registry.setActive(ghost, false)
      ).to.be.revertedWithCustomError(registry, "UnknownPlayer");
    });
  });

  describe("ownership", () => {
    it("requires the new owner to accept, in two steps", async () => {
      await registry.transferOwnership(bob.address);

      // Still the old owner until acceptance.
      expect(await registry.owner()).to.equal(owner.address);
      expect(await registry.pendingOwner()).to.equal(bob.address);

      await registry.connect(bob).acceptOwnership();
      expect(await registry.owner()).to.equal(bob.address);
    });

    it("refuses acceptance from anyone but the pending owner", async () => {
      await registry.transferOwnership(bob.address);
      await expect(
        registry.connect(carol).acceptOwnership()
      ).to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount");
    });
  });

  describe("unregistered accounts", () => {
    it("report a zero userId", async () => {
      expect(await registry.userIdOf(carol.address)).to.equal(ethers.ZeroHash);
    });

    it("report not registered and not active", async () => {
      const ghost = await registry.userIdFor(name32("NeverExisted"));
      expect(await registry.isRegistered(ghost)).to.equal(false);
      expect(await registry.isActive(ghost)).to.equal(false);
      expect(await registry.accountOf(ghost)).to.equal(ethers.ZeroAddress);
    });
  });
});
