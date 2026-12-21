import { Wallet, Provider, Contract } from "zksync-ethers";
import { readFileSync } from "fs";
import { join } from "path";
import * as hre from "hardhat";

/**
 * Owner-only setup: opens a season and, optionally, a first tournament.
 *
 *   PRIVATE_KEY=0x... DIRECTOR=0x... npx hardhat run scripts/create-season.ts --network anvilZkSync
 *
 * Env:
 *   PRIVATE_KEY   required, the TournamentManager owner
 *   DAYS          season length in days (default 90), starting now
 *   DIRECTOR      if set, also creates a tournament in the new season with this director
 */
async function main() {
  const net = hre.network.name;
  const dep = JSON.parse(readFileSync(join("deployments", `${net}.json`), "utf8"));

  const pk = process.env.PRIVATE_KEY;
  if (!pk) throw new Error("PRIVATE_KEY is required");
  const provider = new Provider((hre.network.config as any).url);
  const wallet = new Wallet(pk, provider);

  const artifact = await hre.artifacts.readArtifact("TournamentManager");
  const manager = new Contract(dep.contracts.TournamentManager, artifact.abi, wallet);

  const startsAt = Math.floor(Date.now() / 1000);
  const endsAt = startsAt + Number(process.env.DAYS ?? 90) * 24 * 60 * 60;

  const seasonId = await manager.createSeason.staticCall(startsAt, endsAt);
  await (await manager.createSeason(startsAt, endsAt)).wait();
  console.log(`season ${seasonId} created  ${new Date(startsAt * 1000).toISOString()} -> ${new Date(endsAt * 1000).toISOString()}`);

  if (process.env.DIRECTOR) {
    const t = await manager.createTournament.staticCall(seasonId, process.env.DIRECTOR);
    await (await manager.createTournament(seasonId, process.env.DIRECTOR)).wait();
    console.log(`tournament ${t} created in season ${seasonId}, director ${process.env.DIRECTOR}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
