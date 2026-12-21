import { Wallet, Provider, Contract } from "zksync-ethers";
import { ethers } from "ethers";
import { readFileSync } from "fs";
import { join } from "path";
import * as hre from "hardhat";

/**
 * Operational tasks for a deployed paymaster.
 *
 *   npx hardhat run scripts/paymaster-admin.ts --network zkSyncSepolia
 *
 * Env:
 *   PRIVATE_KEY  required, must be the paymaster owner for write actions
 *   ACTION       status | fund | withdraw | budget | operator | pause | unpause   (default status)
 *   AMOUNT       ETH, for fund/withdraw/budget; `all` withdraws the whole balance
 *   ADDRESS      for operator / withdraw destination
 *   ENABLE       true|false for operator (default true)
 */
async function main() {
  const net = hre.network.name;
  const file = join("deployments", `${net}.json`);
  const dep = JSON.parse(readFileSync(file, "utf8"));
  const addr = dep.contracts.TournamentPaymaster;

  const provider = new Provider((hre.network.config as any).url);
  const pk = process.env.PRIVATE_KEY;
  const wallet = pk ? new Wallet(pk, provider) : undefined;

  const artifact = await hre.artifacts.readArtifact("TournamentPaymaster");
  const paymaster = new Contract(addr, artifact.abi, wallet ?? provider);

  const action = (process.env.ACTION ?? "status").toLowerCase();
  const balance = await provider.getBalance(addr);

  const status = async () => {
    console.log(`network     ${net}`);
    console.log(`paymaster   ${addr}`);
    console.log(`owner       ${await paymaster.owner()}`);
    console.log(`balance     ${ethers.formatEther(balance)} ETH`);
    console.log(`paused      ${await paymaster.paused()}`);
    console.log(`cooldown    ${await paymaster.cooldown()} s`);
    console.log(`maxGas      ${await paymaster.maxSponsoredGas()}`);
    console.log(`budget      ${ethers.formatEther(await paymaster.dailyBudget())} ETH a day`);
    console.log(`newcomers   ${await paymaster.newcomerDailyLimit()} a day`);

    // Rough runway, using the measured cost of a full 8-player tournament.
    const perTournament = ethers.parseEther("0.000058");
    if (balance > 0n && perTournament > 0n) {
      console.log(`\n~${balance / perTournament} tournaments of runway at current L1 prices`);
      console.log("  (floor estimate: L1 is cheap right now, so budget well above it)");
    }
    if (balance < ethers.parseEther("0.01")) {
      console.log("\n  ! balance is low, top up before the next event");
    }
  };

  const need = (v: string | undefined, name: string) => {
    if (!v) throw new Error(`${name} is required for ACTION=${action}`);
    return v;
  };

  switch (action) {
    case "status":
      await status();
      break;

    case "fund": {
      if (!wallet) throw new Error("PRIVATE_KEY is required");
      const value = ethers.parseEther(need(process.env.AMOUNT, "AMOUNT"));
      const tx = await wallet.sendTransaction({ to: addr, value });
      await tx.wait();
      console.log(`funded ${ethers.formatEther(value)} ETH  (${tx.hash})`);
      break;
    }

    case "withdraw": {
      if (!wallet) throw new Error("PRIVATE_KEY is required");
      const to = process.env.ADDRESS ?? wallet.address;
      // The contract reads 0 as "everything", so that has to be asked for by name.
      const asked = need(process.env.AMOUNT, "AMOUNT");
      const amount = asked === "all" ? 0n : ethers.parseEther(asked);
      if (asked !== "all" && amount <= 0n) throw new Error("AMOUNT must be above 0, or `all`");
      const tx = await paymaster.withdraw(to, amount);
      await tx.wait();
      console.log(`withdrew to ${to}  (${tx.hash})`);
      break;
    }

    case "budget": {
      if (!wallet) throw new Error("PRIVATE_KEY is required");
      const value = ethers.parseEther(need(process.env.AMOUNT, "AMOUNT"));
      const tx = await paymaster.setDailyBudget(value);
      await tx.wait();
      console.log(`daily budget ${ethers.formatEther(value)} ETH  (${tx.hash})`);
      break;
    }

    case "operator": {
      if (!wallet) throw new Error("PRIVATE_KEY is required");
      const who = need(process.env.ADDRESS, "ADDRESS");
      const enable = (process.env.ENABLE ?? "true") === "true";
      const tx = await paymaster.setOperator(who, enable);
      await tx.wait();
      console.log(`operator ${who} = ${enable}  (${tx.hash})`);
      break;
    }

    case "pause":
    case "unpause": {
      if (!wallet) throw new Error("PRIVATE_KEY is required");
      const tx = await paymaster.setPaused(action === "pause");
      await tx.wait();
      console.log(`paused = ${action === "pause"}  (${tx.hash})`);
      break;
    }

    default:
      throw new Error(`unknown ACTION: ${action}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
