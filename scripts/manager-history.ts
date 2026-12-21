import { ContractFactory, Contract, Provider, Wallet } from "zksync-ethers";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import * as hre from "hardhat";
import { CLOSED, OPERATOR, PLAYER, directorSelectors, playerSelectors } from "./lib/audiences";
import { HistoryFile, checkHistory, exportHistory, importHistory } from "./lib/history";

/**
 * Backs up the TournamentManager's history, and replaces the contract with one holding a
 * corrected history. The registry and the paymaster stay. The old contract stays readable
 * on chain, and the new one names it in `replaces`.
 *
 *   ACTION=export FILE=history.json npx hardhat run scripts/manager-history.ts --network <net>
 *   (edit the steps in history.json)
 *   ACTION=check  FILE=history.json ...      shows what would change; sends nothing
 *   ACTION=redeploy FILE=history.json PRIVATE_KEY=0x... ...
 *
 * Env:
 *   PRIVATE_KEY  for redeploy: pays for it. If it is also the paymaster's owner, sponsorship
 *                moves to the new contract; otherwise the calls to make are printed.
 *   RESUME       for redeploy: address of a new contract whose import was interrupted
 */
async function main() {
  const net = hre.network.name;
  const depFile = join("deployments", `${net}.json`);
  const dep = JSON.parse(readFileSync(depFile, "utf8"));
  const provider = new Provider((hre.network.config as any).url);
  const where = {
    provider,
    registry: dep.contracts.PlayerRegistry,
    manager: dep.contracts.TournamentManager,
    fromBlock: dep.deployBlock,
  };
  const path = process.env.FILE;
  if (!path) throw new Error("FILE is required");
  const action = process.env.ACTION ?? "check";

  if (action === "export") {
    if (existsSync(path)) throw new Error(`${path} already exists`);
    const file = await exportHistory(where, net);
    // One step per line, so that a correction reads well in a diff.
    const { steps, ...head } = file;
    const body = steps.map((s) => "    " + JSON.stringify(s)).join(",\n");
    writeFileSync(path, JSON.stringify(head, null, 2).replace(/\n}$/, `,\n  "steps": [\n${body}\n  ]\n}\n`));
    console.log(`${steps.length} steps written to ${path}`);
    return;
  }
  if (action !== "check" && action !== "redeploy") throw new Error(`unknown ACTION: ${action}`);

  const file: HistoryFile = JSON.parse(readFileSync(path, "utf8"));
  const diff = await checkHistory(where, file);
  console.log(diff.length ? diff.join("\n") : "no change");
  if (action === "check") return;

  const pk = process.env.PRIVATE_KEY;
  if (!pk) throw new Error("PRIVATE_KEY is required");
  const wallet = new Wallet(pk, provider);
  const artifact = await hre.artifacts.readArtifact("TournamentManager");
  const old = new Contract(where.manager, artifact.abi, wallet);
  const owner: string = await old.owner();

  let next = process.env.RESUME;
  if (!next) {
    const made = await new ContractFactory(artifact.abi, artifact.bytecode, wallet).deploy(
      wallet.address,
      where.registry
    );
    await made.waitForDeployment();
    next = await made.getAddress();
  }
  console.log(`new TournamentManager ${next}  (if interrupted: RESUME=${next})`);
  await importHistory(where, file, next, wallet, console.log);
  console.log("replayed, verified and sealed");

  const manager = new Contract(next, artifact.abi, wallet);
  if (owner !== wallet.address) {
    await (await manager.transferOwnership(owner)).wait();
    console.log(`ownership offered to ${owner}, who must call acceptOwnership()`);
  }

  // Sponsorship opens for the new contract and closes for the old one.
  const pmAbi = (await hre.artifacts.readArtifact("TournamentPaymaster")).abi;
  const paymaster = new Contract(dep.contracts.TournamentPaymaster, pmAbi, wallet);
  const [players, directors] = [playerSelectors(manager.interface), directorSelectors(manager.interface)];
  const calls: [string, string[], number][] = [
    [next, players, PLAYER],
    [next, directors, OPERATOR],
    [where.manager, [...players, ...directors], CLOSED],
  ];
  const mine = (await paymaster.owner()) === wallet.address;
  if (!mine) console.log(`\nThe paymaster's owner must make these calls to ${dep.contracts.TournamentPaymaster}:`);
  for (const c of calls) {
    if (mine) await (await paymaster.setAllowedBatch(...c)).wait();
    else console.log(`  setAllowedBatch(${JSON.stringify(c).slice(1, -1)})`);
  }

  dep.previousManagers = [...(dep.previousManagers ?? []), where.manager];
  dep.contracts.TournamentManager = next;
  writeFileSync(depFile, JSON.stringify(dep, null, 2) + "\n");
  console.log(`\nwrote ${depFile}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exitCode = 1;
});
