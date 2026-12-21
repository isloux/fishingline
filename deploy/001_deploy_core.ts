require("dotenv").config();
import { Wallet } from "zksync-ethers";
import { Deployer } from "@matterlabs/hardhat-zksync-deploy";
import { HardhatRuntimeEnvironment } from "hardhat/types";
import { ethers } from "ethers";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";

/**
 * Deploys the full system and opens the paymaster for exactly the calls players and
 * directors need.
 *
 *   npx hardhat deploy-zksync --script 001_deploy_core.ts --network zkSyncSepolia
 *
 * Env:
 *   DEPLOYER_PRIVATE_KEY  required
 *   OWNER                 superuser address (default: deployer). Use a Safe in production.
 *   PAYMASTER_FUNDING     ETH to send to the paymaster (default 0.05)
 *   COOLDOWN              seconds between two sponsored uses of one call by a player (default 60)
 *   DAILY_BUDGET          most ETH spent on gas per day (default 0.01)
 *   NEWCOMERS_PER_DAY     sponsored username claims per day (default 100)
 *   MAX_SPONSORED_GAS     per-transaction gas ceiling (default 3 000 000)
 */
export default async function (hre: HardhatRuntimeEnvironment) {
  const pk = process.env.DEPLOYER_PRIVATE_KEY;
  if (!pk) throw new Error("DEPLOYER_PRIVATE_KEY is not set");

  const wallet = new Wallet(pk);
  const deployer = new Deployer(hre, wallet);

  const owner = process.env.OWNER ?? wallet.address;
  const funding = ethers.parseEther(process.env.PAYMASTER_FUNDING ?? "0.05");
  const cooldown = BigInt(process.env.COOLDOWN ?? 60);
  const maxGas = BigInt(process.env.MAX_SPONSORED_GAS ?? 3_000_000);
  const dailyBudget = ethers.parseEther(process.env.DAILY_BUDGET ?? "0.01");
  const newcomers = Number(process.env.NEWCOMERS_PER_DAY ?? 100);

  console.log(`network   ${hre.network.name}`);
  console.log(`deployer  ${wallet.address}`);
  console.log(`owner     ${owner}`);
  if (owner === wallet.address) {
    console.log("  ! owner is the deployer EOA. Transfer to a Safe before mainnet.");
  }

  // --- contracts
  const registry = await deployer.deploy(
    await deployer.loadArtifact("PlayerRegistry"),
    [owner]
  );
  const registryAddr = await registry.getAddress();
  // Where clients start reading events: nothing of ours is older.
  const deployBlock = (await registry.deploymentTransaction()!.wait())!.blockNumber;
  console.log(`PlayerRegistry      ${registryAddr}`);

  const manager = await deployer.deploy(
    await deployer.loadArtifact("TournamentManager"),
    [owner, registryAddr]
  );
  const managerAddr = await manager.getAddress();
  console.log(`TournamentManager   ${managerAddr}`);

  // The paymaster is owned by the deployer at first so it can be configured below,
  // then handed to the real owner at the end.
  const paymaster = await deployer.deploy(
    await deployer.loadArtifact("TournamentPaymaster"),
    // Decimal strings, not BigInt: the deploy plugin JSON-serializes constructor args.
    [wallet.address, registryAddr, cooldown.toString(), maxGas.toString(), dailyBudget.toString(), newcomers]
  );
  const paymasterAddr = await paymaster.getAddress();
  console.log(`TournamentPaymaster ${paymasterAddr}`);

  // --- allowlist: only what players and directors actually call
  const sel = (iface: ethers.Interface, sig: string) =>
    iface.getFunction(sig)!.selector;

  const rIface = registry.interface;
  const mIface = manager.interface;

  // TournamentPaymaster.Audience
  const [NEWCOMER, PLAYER, OPERATOR] = [1, 2, 3];

  const registrySelectors = [sel(rIface, "claimUsername(bytes32)")];
  const playerSelectors = [sel(mIface, "register(uint32)"), sel(mIface, "withdraw(uint32)")];
  // Sponsored for operators only: see setOperator.
  const directorSelectors = [
    sel(mIface, "startTournament(uint32)"),
    sel(mIface, "closeLateReg(uint32)"),
    sel(mIface, "markNoShow(uint32,uint16[])"),
    sel(mIface, "eliminate(uint32,(uint16,uint16)[])"),
    sel(mIface, "undoElimination(uint32,uint16,bytes32)"),
    sel(mIface, "finish(uint32,bytes32)"),
    sel(mIface, "cancelTournament(uint32,string)"),
  ];

  await (
    await paymaster.setAllowedBatch(registryAddr, registrySelectors, NEWCOMER)
  ).wait();
  await (
    await paymaster.setAllowedBatch(managerAddr, playerSelectors, PLAYER)
  ).wait();
  await (
    await paymaster.setAllowedBatch(managerAddr, directorSelectors, OPERATOR)
  ).wait();
  console.log(
    `allowlist           ${registrySelectors.length + playerSelectors.length + directorSelectors.length} selectors`
  );

  // Superuser calls (lockResults, amend, createSeason, createTournament) are
  // deliberately absent: the operator can afford its own gas, and sponsoring them
  // would widen the paymaster's exposure for no benefit.

  // --- funding
  if (funding > 0n) {
    await (
      await deployer.zkWallet.sendTransaction({ to: paymasterAddr, value: funding })
    ).wait();
    console.log(`funded              ${ethers.formatEther(funding)} ETH`);
  }

  // --- hand over ownership (two-step: the owner must accept)
  if (owner !== wallet.address) {
    await (await paymaster.transferOwnership(owner)).wait();
    console.log(`ownership offered   ${owner} (must call acceptOwnership)`);
  }

  // --- record the addresses for the frontend
  const out = {
    backend: "zksync", // see createLedger() in ledger/index.ts
    network: hre.network.name,
    chainId: Number((await deployer.zkWallet.provider.getNetwork()).chainId),
    deployedAt: new Date().toISOString(),
    owner,
    deployBlock,
    contracts: {
      PlayerRegistry: registryAddr,
      TournamentManager: managerAddr,
      TournamentPaymaster: paymasterAddr,
    },
  };
  mkdirSync("deployments", { recursive: true });
  const path = join("deployments", `${hre.network.name}.json`);
  writeFileSync(path, JSON.stringify(out, null, 2) + "\n");
  console.log(`\nwrote ${path}`);

  console.log("\nNext:");
  console.log("  1. Have the owner call acceptOwnership() on the paymaster");
  console.log("  2. setOperator(<director>, true): directors are not sponsored without it");
  console.log("  3. createSeason(startsAt, endsAt)");
  console.log("  4. Verify: npx hardhat verify --network <net> <address> <args...>");
}
