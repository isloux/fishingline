import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";

/**
 * Gas benchmark for a representative live event.
 *
 *   npx hardhat run scripts/gas.ts
 *   FIELD=8 npx hardhat run scripts/gas.ts
 *
 * Measures both elimination patterns: one call per bust (live), and one call at the
 * end carrying the whole log (the offline-first pattern the frontend uses).
 */
const FIELD = Number(process.env.FIELD ?? 30);
const DAY = 24 * 60 * 60;

const name32 = (s: string) => ethers.encodeBytes32String(s);
const n = (v: number) => v.toLocaleString("en-US").replace(/,/g, " ");

async function main() {
  const signers = await ethers.getSigners();
  const [superuser, director] = signers;
  const players = signers.slice(2, 2 + FIELD);

  if (players.length < FIELD) {
    throw new Error(`need ${FIELD} player signers, have ${signers.length - 2}`);
  }

  const g = async (p: Promise<any>) => Number((await (await p).wait()).gasUsed);
  const deployGas = async (c: any) =>
    Number((await c.deploymentTransaction()!.wait()).gasUsed);

  const registry = await (
    await ethers.getContractFactory("PlayerRegistry")
  ).deploy(superuser.address);
  const registryDeploy = await deployGas(registry);

  const manager = await (
    await ethers.getContractFactory("TournamentManager")
  ).deploy(superuser.address, await registry.getAddress());
  const managerDeploy = await deployGas(manager);

  const now = await time.latest();
  const season = await g(manager.createSeason(now, now + 365 * DAY));

  // --- one-time per player, ever
  let claim = 0;
  for (let i = 0; i < FIELD; i++) {
    claim += await g(registry.connect(players[i]).claimUsername(name32(`p-${i}`)));
  }

  /** Runs one whole tournament and returns its gas, excluding username claims. */
  async function runTournament(batched: boolean) {
    const t = Number(await manager.createTournament.staticCall(0, director.address));
    const create = await g(manager.createTournament(0, director.address));

    let register = 0;
    for (let i = 0; i < FIELD; i++) {
      register += await g(manager.connect(players[i]).register(t));
    }

    const started = await g(manager.connect(director).startTournament(t));
    const closed = await g(manager.connect(director).closeLateReg(t));

    const busts = [];
    for (let i = FIELD - 1; i >= 1; i--) busts.push({ entryIdx: i, by: 0 });

    let eliminate = 0;
    if (batched) {
      eliminate = await g(manager.connect(director).eliminate(t, busts));
    } else {
      for (const b of busts) {
        eliminate += await g(manager.connect(director).eliminate(t, [b]));
      }
    }

    const finished = await g(manager.connect(director).finish(t, ethers.ZeroHash));
    const locked = await g(manager.lockResults(t));

    return {
      create,
      register,
      started,
      closed,
      eliminate,
      finished,
      locked,
      total:
        create + register + started + closed + eliminate + finished + locked,
    };
  }

  const live = await runTournament(false);
  const batch = await runTournament(true);

  const row = (label: string, value: number, per?: number) =>
    console.log(
      `  ${label.padEnd(30)}${n(value).padStart(10)}` +
        (per ? `   ${n(Math.round(value / per))} each` : "")
    );

  console.log(`\n=== ${FIELD}-player freezeout ===\n`);
  console.log("One-time, ever:");
  row("deploy PlayerRegistry", registryDeploy);
  row("deploy TournamentManager", managerDeploy);
  row("createSeason", season);
  row(`claimUsername x${FIELD}`, claim, FIELD);

  console.log("\nPer tournament, one call per bust:");
  row("createTournament", live.create);
  row(`register x${FIELD}`, live.register, FIELD);
  row("startTournament", live.started);
  row("closeLateReg", live.closed);
  row(`eliminate x${FIELD - 1}`, live.eliminate, FIELD - 1);
  row("finish", live.finished);
  row("lockResults", live.locked);
  console.log("  " + "-".repeat(40));
  row("TOTAL", live.total);

  console.log("\nPer tournament, one batched call at the end:");
  row("eliminate x1 (all busts)", batch.eliminate);
  console.log("  " + "-".repeat(40));
  row("TOTAL", batch.total);
  row("saving vs per-bust", live.total - batch.total);
  console.log();
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
