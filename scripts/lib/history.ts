import { Contract, Provider, Signer } from "ethers";
import { ContractLedger, LedgerError, Step, encodeSteps, toSteps, verifyTournament } from "../../ledger";
import { managerAbi } from "../../ledger/contract/abi";
import { toLedgerError } from "../../ledger/contract/contractLedger";

/** A TournamentManager's history in a file: the backup, and what is edited to correct it. */
export interface HistoryFile {
  network: string;
  registry: string;
  manager: string;
  exportedAt: string;
  /** Last event at export. Shows whether anything was recorded since. */
  lastSeq: number;
  steps: Step[];
}

export interface Where {
  provider: Provider;
  registry: string;
  manager: string;
  fromBlock?: number;
}

const BATCH = 20;

const managerEvents = async (w: Where) =>
  (await new ContractLedger(w).events()).filter((e) => !e.name.startsWith("Player"));

export async function exportHistory(w: Where, network: string): Promise<HistoryFile> {
  const events = await managerEvents(w);
  return {
    network,
    registry: w.registry,
    manager: w.manager,
    exportedAt: new Date().toISOString(),
    lastSeq: events.at(-1)?.seq ?? 0,
    steps: toSteps(events),
  };
}

/** What differs from the live history, for a person to check before replaying. */
export function changes(before: Step[], after: Step[]): string[] {
  const left = before.map((s) => JSON.stringify(s));
  const added: string[] = [];
  for (const s of after.map((x) => JSON.stringify(x))) {
    const i = left.indexOf(s);
    if (i < 0) added.push(`+ ${s}`);
    else left.splice(i, 1);
  }
  const out = [...left.map((s) => `- ${s}`), ...added];
  const same = JSON.stringify(before) === JSON.stringify(after);
  return out.length || same ? out : ["the same actions, in another order"];
}

/** Refuses a file that is stale, or names players the registry does not know. */
export async function checkHistory(w: Where, file: HistoryFile): Promise<string[]> {
  if (file.manager.toLowerCase() !== w.manager.toLowerCase() || file.registry.toLowerCase() !== w.registry.toLowerCase()) {
    throw new Error("this file was exported from another deployment");
  }
  const live = await managerEvents(w);
  if ((live.at(-1)?.seq ?? 0) !== file.lastSeq) {
    throw new Error("something was recorded since this export; export again and redo the correction");
  }
  const ledger = new ContractLedger(w);
  const players = new Set(file.steps.flatMap((s) => ("player" in s ? [s.player] : [])));
  for (const p of players) if (!(await ledger.playerOf(p))) throw new Error(`no player ${p} in the registry`);
  encodeSteps(file.steps); // throws on a malformed step
  return changes(toSteps(live), file.steps);
}

/**
 * Replays the history into `next`, an empty manager owned by `signer`, checks the result
 * and seals it. Safe to repeat after an interruption, with the same file.
 */
export async function importHistory(
  w: Where,
  file: HistoryFile,
  next: string,
  signer: Signer,
  log: (line: string) => void = () => {}
): Promise<void> {
  const manager = new Contract(next, managerAbi, signer);
  const send = async (fn: string, ...args: unknown[]) => {
    await manager.getFunction(fn).staticCall(...args); // names the rule that refuses, if any
    await (await manager.getFunction(fn).send(...args)).wait();
  };

  if (await manager.replaces().then((a: string) => BigInt(a) === 0n)) await send("beginImport", w.manager);
  else if ((await manager.replaces()).toLowerCase() !== w.manager.toLowerCase()) {
    throw new Error(`${next} replaces another contract`);
  }
  if (!(await manager.importing())) throw new Error(`${next} is already sealed`);

  const steps = encodeSteps(file.steps);
  for (let i = Number(await manager.stepsReplayed()); i < steps.length; i += BATCH) {
    try {
      await send("replay", i, steps.slice(i, i + BATCH));
    } catch (e: any) {
      const { code, message } = toLedgerError(e);
      const why = code === "BackendError" ? message : code;
      const bad = await firstRefused(manager, i, steps.slice(i, i + BATCH));
      throw new Error(`step ${bad} is not possible: ${why}  ${JSON.stringify(file.steps[bad])}`);
    }
    log(`replayed ${Math.min(i + BATCH, steps.length)}/${steps.length}`);
  }

  // Compare before sealing: until then the contract can still be thrown away.
  const ledger = new ContractLedger({ ...w, manager: next });
  const rebuilt = toSteps(await managerEvents({ ...w, manager: next }));
  if (changes(rebuilt, file.steps).length) throw new LedgerError("ImportMismatch", "the replayed history differs");
  for (let t = 0; t < (await ledger.tournamentCount()); t++) {
    const { ok, problems } = await verifyTournament(ledger, t);
    if (!ok) throw new LedgerError("ImportMismatch", `tournament ${t}: ${problems.join("; ")}`);
  }
  await send("sealImport");
}

async function firstRefused(manager: Contract, from: number, batch: unknown[]): Promise<number> {
  for (let n = 1; n < batch.length; n++) {
    try {
      await manager.replay.staticCall(from, batch.slice(0, n));
    } catch {
      return from + n - 1;
    }
  }
  return from + batch.length - 1;
}
