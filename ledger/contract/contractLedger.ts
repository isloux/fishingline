import {
  Contract,
  type ContractTransactionReceipt,
  Interface,
  type Log,
  type Provider,
  type Signer,
  ZeroAddress,
  getAddress,
  isAddress,
  zeroPadValue,
  toBeHex,
} from "ethers";
import { utils } from "zksync-ethers";
import { managerAbi, paymasterAbi, registryAbi } from "./abi";
import { checkUsername, decodeName, encodeName } from "../username";
import * as T from "../types";
import { foldOrder } from "../hash";
import { eliminationOrder } from "../order";

export interface ContractLedgerOptions {
  provider: Provider;
  /** Leave out for read-only use. Sponsored calls need a zksync-ethers signer. */
  signer?: Signer;
  registry: string;
  manager: string;
  /** When set, this contract pays the gas of every call its allowlist covers. */
  paymaster?: string;
  /** Block the contracts were deployed in: where the event history starts. */
  fromBlock?: number;
  /** Gas limit of a sponsored call. Must not exceed the paymaster's maxSponsoredGas. */
  sponsoredGasLimit?: bigint;
  /** How long to wait for a transaction before giving up on it. */
  timeoutMs?: number;
}

/** What deploy/001_deploy_core.ts allowlists. The superuser pays for the rest. */
const SPONSORED = new Set([
  "claimUsername",
  "register",
  "withdraw",
  "startTournament",
  "closeLateReg",
  "markNoShow",
  "eliminate",
  "finish",
  "cancelTournament",
  "undoElimination",
]);

const registryIface = new Interface(registryAbi);
const managerIface = new Interface(managerAbi);
const paymasterIface = new Interface(paymasterAbi);

const REGISTRY_EVENTS = ["PlayerRegistered", "PlayerRecovered", "PlayerDeactivated", "PlayerReactivated"];
/** Leaves room to order the logs of one block, within the range of safe integers. */
const LOGS_PER_BLOCK = 2 ** 20;

/** The zkSync backend: the three contracts, unchanged, behind the Ledger interface. */
export class ContractLedger implements T.Ledger {
  readonly kind = "zksync" as const;
  /** 60 busts, each crediting someone, took 1.3M gas on anvil-zksync; the paymaster caps at 3M. */
  readonly maxBatch = 60;

  private readonly registry: Contract;
  private readonly manager: Contract;
  private readonly blockTimes = new Map<number, Promise<number>>();
  private imported?: Promise<{ seq: number; at: number; tx: string }[]>;

  constructor(private readonly opts: ContractLedgerOptions) {
    const runner = opts.signer ?? opts.provider;
    this.registry = new Contract(opts.registry, registryIface, runner);
    this.manager = new Contract(opts.manager, managerIface, runner);
  }

  // ------------------------------------------------------------- identity

  async me(): Promise<T.Me | null> {
    if (!this.opts.signer) return null;
    const account = await this.opts.signer.getAddress();
    const [id, owner] = await Promise.all([
      this.read(this.registry, "userIdOf", account),
      this.read(this.manager, "owner"),
    ]);
    return { account, userId: id === T.ZERO_HASH ? null : id, isSuperuser: owner === account };
  }

  /** Links a username to the signing account. The zkSync counterpart of HttpLedger.signUp. */
  async claimUsername(username: string): Promise<T.Hex32> {
    const receipt = await this.write(this.registry, "claimUsername", encodeName(checkUsername(username)));
    return this.emitted(receipt, "PlayerRegistered").userId;
  }

  /** Superuser only: moves an identity to a new account, for a player who lost theirs. */
  async recoverAccount(userId: T.Hex32, newAccount: T.AccountId, reason: string): Promise<void> {
    await this.write(
      this.registry,
      "recoverAccount",
      T.checkHex32(userId, "player id"),
      checkAddress(newAccount),
      T.checkReason(reason)
    );
  }

  // --------------------------------------------------------------- writes

  async register(t: number) {
    const receipt = await this.write(this.manager, "register", T.checkId(t));
    return Number(this.emitted(receipt, "Registered").entryIdx);
  }
  async withdraw(t: number) {
    await this.write(this.manager, "withdraw", T.checkId(t));
  }
  async startTournament(t: number) {
    await this.write(this.manager, "startTournament", T.checkId(t));
  }
  async closeLateReg(t: number) {
    await this.write(this.manager, "closeLateReg", T.checkId(t));
  }
  async markNoShow(t: number, entryIdxs: number[]) {
    await this.write(
      this.manager,
      "markNoShow",
      T.checkId(t),
      T.checkBatch(entryIdxs, this.maxBatch, T.checkEntryIdx)
    );
  }
  async eliminate(t: number, busts: T.Knockout[]) {
    await this.write(this.manager, "eliminate", T.checkId(t), T.checkBatch(busts, this.maxBatch, T.checkKnockout));
  }
  async undoElimination(t: number) {
    // The contract wants the running hash as it was before the latest bust.
    const order = eliminationOrder(await this.allEntries(t));
    const last = order.pop();
    const before = foldOrder(order.map((e) => ({ entryIdx: e.entryIdx, by: e.eliminatedBy })));
    await this.write(this.manager, "undoElimination", t, last?.entryIdx ?? 0, before);
  }
  async finish(t: number, logRoot: T.Hex32) {
    await this.write(this.manager, "finish", T.checkId(t), T.checkHex32(logRoot, "log root"));
  }
  async cancelTournament(t: number, reason: string) {
    await this.write(this.manager, "cancelTournament", T.checkId(t), T.checkReason(reason));
  }
  async createSeason(startsAt: number, endsAt: number) {
    const receipt = await this.write(
      this.manager,
      "createSeason",
      T.checkTime(startsAt, "start time"),
      T.checkTime(endsAt, "end time")
    );
    return Number(this.emitted(receipt, "SeasonCreated").seasonId);
  }
  async closeSeason(seasonId: number) {
    await this.write(this.manager, "closeSeason", T.checkId(seasonId));
  }
  async createTournament(seasonId: number, director: T.AccountId) {
    const receipt = await this.write(
      this.manager,
      "createTournament",
      T.checkId(seasonId),
      checkAddress(director || ZeroAddress)
    );
    return Number(this.emitted(receipt, "TournamentCreated").tournamentId);
  }
  async setDirector(t: number, director: T.AccountId) {
    await this.write(this.manager, "setDirector", T.checkId(t), checkAddress(director || ZeroAddress));
  }
  async lockResults(t: number) {
    await this.write(this.manager, "lockResults", T.checkId(t));
  }
  async setActive(userId: T.Hex32, active: boolean) {
    await this.write(this.registry, "setActive", T.checkHex32(userId, "player id"), active === true);
  }

  // ---------------------------------------------------------------- views

  async playerOf(userId: T.Hex32): Promise<T.Player | null> {
    const id = T.checkHex32(userId, "player id");
    const p = await this.read(this.registry, "playerOf", id);
    if (p.account === ZeroAddress) return null;
    return {
      userId: id,
      account: p.account,
      displayName: decodeName(p.displayName),
      registeredAt: Number(p.registeredAt),
      active: p.active,
    };
  }

  async seasonCount() {
    return Number(await this.read(this.manager, "seasonCount"));
  }
  async season(seasonId: number): Promise<T.Season | null> {
    if (T.checkId(seasonId) >= (await this.seasonCount())) return null;
    const s = await this.read(this.manager, "seasons", seasonId);
    return {
      id: seasonId,
      startsAt: Number(s.startsAt),
      endsAt: Number(s.endsAt),
      tournamentCount: Number(s.tournamentCount),
      open: s.open,
    };
  }
  async tournamentCount() {
    return Number(await this.read(this.manager, "tournamentCount"));
  }
  async tournament(t: number): Promise<T.Tournament | null> {
    const tn = await this.read(this.manager, "tournaments", T.checkId(t));
    if (tn.director === ZeroAddress) return null; // never zero once created
    return {
      id: t,
      seasonId: Number(tn.seasonId),
      confirmedCount: Number(tn.confirmedCount),
      eliminatedCount: Number(tn.eliminatedCount),
      status: Number(tn.status),
      lateRegOpen: tn.lateRegOpen,
      director: tn.director,
      logRoot: tn.logRoot,
      orderHash: tn.orderHash,
      resultsHash: tn.resultsHash,
    };
  }
  async allEntries(t: number): Promise<T.Entry[]> {
    const all: any[] = await this.read(this.manager, "allEntries", T.checkId(t));
    return all.map((e, entryIdx) => ({
      entryIdx,
      player: e.player,
      registeredAt: Number(e.registeredAt),
      status: Number(e.status),
      elimPos: Number(e.elimPosPlus1),
      eliminatedBy: Number(e.eliminatedBy),
    }));
  }
  async activeEntryOf(t: number, player: T.Hex32) {
    const [found, idx] = await this.read(
      this.manager,
      "activeEntryOf",
      T.checkId(t),
      T.checkHex32(player, "player id")
    );
    return found ? Number(idx) : null;
  }
  async placeOf(t: number, entryIdx: number) {
    return Number(await this.read(this.manager, "placeOf", T.checkId(t), T.checkEntryIdx(entryIdx)));
  }
  async computeResultsHash(t: number): Promise<T.Hex32> {
    // The contract answers for any id; an unknown one has no result to hash.
    if (!(await this.tournament(t))) throw new T.LedgerError("UnknownTournament");
    return this.read(this.manager, "computeResultsHash", t);
  }

  // --------------------------------------------------------------- events

  async events(filter?: T.EventFilter): Promise<T.LedgerEvent[]> {
    const f = T.checkFilter(filter);
    const names = T.matchingNames(f);
    const onRegistry = names.filter((n) => REGISTRY_EVENTS.includes(n));
    const onManager = names.filter((n) => !REGISTRY_EVENTS.includes(n));

    // tournamentId is the first indexed argument of every tournament event, and player the
    // second of every entry event, so the node does the filtering.
    const id = f.tournamentId === undefined ? null : zeroPadValue(toBeHex(f.tournamentId), 32);
    const from = Math.max(
      this.opts.fromBlock ?? 0,
      f.afterSeq === undefined ? 0 : Math.floor(f.afterSeq / LOGS_PER_BLOCK)
    );
    const topic0 = (iface: Interface, ns: string[]) => ns.map((n) => iface.getEvent(n)!.topicHash);
    const [a, b] = await this.guard(async () => {
      const to = await this.opts.provider.getBlockNumber();
      return Promise.all([
        onRegistry.length ? this.logs(this.opts.registry, [topic0(registryIface, onRegistry)], from, to) : [],
        onManager.length
          ? this.logs(this.opts.manager, [topic0(managerIface, onManager), id, f.player ?? null], from, to)
          : [],
      ]);
    });

    const logs = [...a, ...b]
      .map((log) => ({ log, seq: log.blockNumber * LOGS_PER_BLOCK + log.index }))
      .filter((l) => f.afterSeq === undefined || l.seq > f.afterSeq)
      .sort((x, y) => x.seq - y.seq);
    const imported = onManager.length && logs.length ? await this.importTimes() : [];
    return Promise.all(
      logs.map(async ({ log, seq }) => ({
        seq,
        at: originalTime(imported, log, seq) ?? (await this.blockTime(log.blockNumber)),
        ...decode(log),
      }))
    );
  }

  /**
   * When the events of an imported history first happened: each Replayed event dates the
   * ones after it. Imports end before a contract can be used, so asking once is enough.
   */
  private importTimes() {
    this.imported ??= this.guard(async () => {
      const topics = [managerIface.getEvent("Replayed")!.topicHash];
      const to = await this.opts.provider.getBlockNumber();
      const logs = await this.logs(this.opts.manager, topics, this.opts.fromBlock ?? 0, to);
      return logs
        .map((l) => ({
          seq: l.blockNumber * LOGS_PER_BLOCK + l.index,
          at: Number(managerIface.parseLog(l)!.args[0]), // by position: args.at is a method
          tx: l.transactionHash,
        }))
        .sort((a, b) => a.seq - b.seq);
    });
    this.imported.catch(() => (this.imported = undefined));
    return this.imported;
  }

  /** Nodes cap the size of one answer, so an oversized range is halved until it fits. */
  private async logs(address: string, topics: (string | string[] | null)[], from: number, to: number): Promise<Log[]> {
    if (from > to) return [];
    // A trailing null is not "anything": it demands that the event has that many topics.
    topics = topics.slice(0, topics.findLastIndex((x) => x !== null) + 1);
    try {
      return await this.opts.provider.getLogs({ address, topics, fromBlock: from, toBlock: to });
    } catch (e: any) {
      const tooBig = /more than|too (many|large)|limit|range/i.test(String(e?.message));
      if (!tooBig || from === to) throw e;
      const mid = Math.floor((from + to) / 2);
      return [...(await this.logs(address, topics, from, mid)), ...(await this.logs(address, topics, mid + 1, to))];
    }
  }

  private blockTime(block: number): Promise<number> {
    let time = this.blockTimes.get(block);
    if (!time) {
      time = this.guard(async () => (await this.opts.provider.getBlock(block))!.timestamp);
      this.blockTimes.set(block, time);
      time.catch(() => this.blockTimes.delete(block));
    }
    return time;
  }

  // ------------------------------------------------------------- plumbing

  private read(contract: Contract, fn: string, ...args: unknown[]): Promise<any> {
    return this.guard(() => contract.getFunction(fn).staticCall(...args));
  }

  private async write(contract: Contract, fn: string, ...args: unknown[]): Promise<ContractTransactionReceipt> {
    if (!this.opts.signer) throw new T.LedgerError("NotAuthenticated");
    const method = contract.getFunction(fn);
    return this.guard(async () => {
      // A dry run first. It names the error if the contract would refuse, and saves the
      // paymaster from paying for a transaction that fails.
      await method.staticCall(...args);
      const overrides = SPONSORED.has(fn) ? await this.sponsorship(contract, fn) : {};
      const tx = await method.send(...args, overrides);
      const receipt = await tx.wait(1, this.opts.timeoutMs ?? 120_000);
      return receipt as ContractTransactionReceipt;
    });
  }

  /**
   * The gas limit is explicit because estimation simulates at maximum gas, which the
   * paymaster's own GasLimitTooHigh check refuses.
   */
  private async sponsorship(contract: Contract, fn: string) {
    if (!this.opts.paymaster) return {};
    // Ask first: a transaction the paymaster declines is just dropped, with no reason given.
    const account = await this.opts.signer!.getAddress();
    const paymaster = new Contract(this.opts.paymaster, paymasterIface, this.opts.provider);
    const reason: string = await paymaster.refusalFor(
      account,
      await contract.getAddress(),
      contract.interface.getFunction(fn)!.selector
    );
    if (reason !== "0x00000000") {
      // Someone holding ETH, such as the superuser, pays for themselves instead.
      if ((await this.opts.provider.getBalance(account)) > 0n) return {};
      throw new T.LedgerError(paymasterIface.parseError(reason)?.name ?? "NotSponsored");
    }
    return {
      gasLimit: this.opts.sponsoredGasLimit ?? 2_900_000n,
      customData: {
        gasPerPubdata: utils.DEFAULT_GAS_PER_PUBDATA_LIMIT,
        paymasterParams: utils.getPaymasterParams(this.opts.paymaster, {
          type: "General",
          innerInput: new Uint8Array(),
        }),
      },
    };
  }

  private emitted(receipt: ContractTransactionReceipt, name: string): Record<string, any> {
    for (const log of receipt.logs) {
      const parsed = managerIface.parseLog(log) ?? registryIface.parseLog(log);
      if (parsed?.name === name) return parsed.args.toObject();
    }
    throw new T.LedgerError("Unexpected", `the transaction emitted no ${name} event`);
  }

  private async guard<R>(call: () => Promise<R>): Promise<R> {
    try {
      return await call();
    } catch (e) {
      throw toLedgerError(e);
    }
  }
}

function originalTime(imported: { seq: number; at: number; tx: string }[], log: Log, seq: number) {
  let [lo, hi] = [0, imported.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (imported[mid].seq < seq) lo = mid + 1;
    else hi = mid;
  }
  const mark = imported[lo - 1];
  return mark?.tx === log.transactionHash ? mark.at : undefined;
}

function checkAddress(v: unknown): string {
  if (!isAddress(v)) throw new T.LedgerError("InvalidArgument", "invalid address");
  return getAddress(v);
}

function decode(log: Log): Pick<T.LedgerEvent, "name" | "args"> {
  const parsed = (managerIface.parseLog(log) ?? registryIface.parseLog(log))!;
  const args: T.LedgerEvent["args"] = {};
  parsed.fragment.inputs.forEach((input, i) => {
    const v = parsed.args[i];
    args[input.name] = typeof v === "bigint" ? Number(v) : input.name === "displayName" ? decodeName(v) : v;
  });
  return { name: parsed.name as T.LedgerEventName, args };
}

/** Finds the contract's error name in the many shapes nodes and libraries wrap it in. */
export function toLedgerError(e: any): T.LedgerError {
  if (e instanceof T.LedgerError) return e;
  if (e?.revert?.name) return new T.LedgerError(e.revert.name, undefined, { cause: e });

  const queue: any[] = [e];
  const seen = new Set<unknown>();
  while (queue.length) {
    const x = queue.shift();
    if (typeof x === "string" && /^0x[0-9a-fA-F]{8,}$/.test(x)) {
      for (const iface of [managerIface, registryIface, paymasterIface]) {
        const name = iface.parseError(x)?.name;
        // Error(string) and Panic carry no name of ours.
        if (name && name !== "Error" && name !== "Panic") return new T.LedgerError(name, undefined, { cause: e });
      }
    } else if (x && typeof x === "object" && !seen.has(x)) {
      seen.add(x);
      queue.push(x.data, x.error, x.info, x.cause);
    }
  }
  if (e?.code === "TIMEOUT") {
    return new T.LedgerError("NotMined", "the transaction was not confirmed in time; check before retrying", {
      cause: e,
    });
  }
  return new T.LedgerError("BackendError", e?.shortMessage ?? e?.message ?? String(e), { cause: e });
}
