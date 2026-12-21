/**
 * The one interface the frontend uses, whichever backend a deployment runs on.
 *
 * Rules, error names, event names and hashes are those of the Solidity contracts; the
 * SQLite backend reproduces them. test/backend/Parity.test.ts holds the two together.
 */

/** Opaque: an address on zkSync, the player's userId in SQLite mode. */
export type AccountId = string;
/** 0x-prefixed, 32 bytes, lower case. */
export type Hex32 = string;

export const NO_ELIMINATOR = 65535;
export const ZERO_HASH: Hex32 = "0x" + "0".repeat(64);
/** Longest reason (cancel, amend, recover) either backend accepts, in characters. */
export const MAX_REASON = 500;

export enum TournamentStatus {
  Registering,
  Running,
  Finished,
  Locked,
  Cancelled,
}

export enum EntryStatus {
  None,
  Registered,
  Withdrawn,
  NoShow,
  Eliminated,
}

export interface Player {
  userId: Hex32;
  account: AccountId;
  displayName: string;
  registeredAt: number;
  active: boolean;
}

export interface Season {
  id: number;
  startsAt: number;
  endsAt: number;
  tournamentCount: number;
  open: boolean;
}

export interface Tournament {
  id: number;
  seasonId: number;
  confirmedCount: number;
  eliminatedCount: number;
  status: TournamentStatus;
  lateRegOpen: boolean;
  director: AccountId;
  logRoot: Hex32;
  orderHash: Hex32;
  resultsHash: Hex32;
}

export interface Entry {
  entryIdx: number;
  player: Hex32;
  registeredAt: number;
  status: EntryStatus;
  /** Position in the elimination order, from 1; 0 when not eliminated. */
  elimPos: number;
  /** Entry index of the knockout player, or NO_ELIMINATOR. */
  eliminatedBy: number;
}

export interface Knockout {
  entryIdx: number;
  by: number;
}

export interface Me {
  account: AccountId;
  /** null until a username is claimed (zkSync only). */
  userId: Hex32 | null;
  isSuperuser: boolean;
}

/** Events about one player's entry; these carry `player` and can be filtered by it. */
export const ENTRY_EVENTS = ["Registered", "Withdrawn", "NoShowRemoved", "Eliminated", "EliminationUndone"] as const;

/** Every event that carries a tournamentId. */
export const TOURNAMENT_EVENTS = [
  ...ENTRY_EVENTS,
  "TournamentCreated",
  "DirectorChanged",
  "TournamentStarted",
  "LateRegClosed",
  "TournamentCancelled",
  "ResultsFinalized",
  "ResultsLocked",
  "ResultsAmended",
] as const;

export const LEDGER_EVENTS = [
  ...TOURNAMENT_EVENTS,
  "SeasonCreated",
  "SeasonClosed",
  "PlayerRegistered",
  "PlayerRecovered",
  "PlayerDeactivated",
  "PlayerReactivated",
] as const;

export type LedgerEventName = (typeof LEDGER_EVENTS)[number];

export interface LedgerEvent {
  /** Increases with time within one backend. Not comparable between backends. */
  seq: number;
  /** Unix seconds. */
  at: number;
  name: LedgerEventName;
  args: Record<string, string | number>;
}

export interface EventFilter {
  names?: LedgerEventName[];
  /** Only events of this tournament. */
  tournamentId?: number;
  /** Only this player's entry events (see ENTRY_EVENTS). */
  player?: Hex32;
  /** Only events after this one, for polling. */
  afterSeq?: number;
}

/**
 * Writes act as the signed-in account and resolve once the change is recorded.
 * Every failure is a LedgerError.
 *
 * Creating an identity and recovering one differ by backend, so they are not here: see
 * ContractLedger.claimUsername / recoverAccount and HttpLedger.signUp / recoverAccount.
 */
export interface Ledger {
  readonly kind: "zksync" | "sqlite";
  /** Most busts or no-shows one call accepts. submitOrder() splits longer lists. */
  readonly maxBatch: number;

  /** The signed-in account, or null. */
  me(): Promise<Me | null>;

  // players
  register(t: number): Promise<number>;
  withdraw(t: number): Promise<void>;

  // the tournament's director
  startTournament(t: number): Promise<void>;
  closeLateReg(t: number): Promise<void>;
  markNoShow(t: number, entryIdxs: number[]): Promise<void>;
  eliminate(t: number, busts: Knockout[]): Promise<void>;
  /** Takes back the latest bust. Repeat to go further; not possible after finish(). */
  undoElimination(t: number): Promise<void>;
  finish(t: number, logRoot: Hex32): Promise<void>;
  /** Also open to the superuser. */
  cancelTournament(t: number, reason: string): Promise<void>;

  // the superuser
  createSeason(startsAt: number, endsAt: number): Promise<number>;
  closeSeason(seasonId: number): Promise<void>;
  createTournament(seasonId: number, director: AccountId): Promise<number>;
  setDirector(t: number, director: AccountId): Promise<void>;
  lockResults(t: number): Promise<void>;
  amend(t: number, newResultsHash: Hex32, reason: string): Promise<void>;
  setActive(userId: Hex32, active: boolean): Promise<void>;

  // views, open to anyone
  playerOf(userId: Hex32): Promise<Player | null>;
  seasonCount(): Promise<number>;
  season(seasonId: number): Promise<Season | null>;
  tournamentCount(): Promise<number>;
  tournament(t: number): Promise<Tournament | null>;
  allEntries(t: number): Promise<Entry[]>;
  activeEntryOf(t: number, player: Hex32): Promise<number | null>;
  placeOf(t: number, entryIdx: number): Promise<number>;
  computeResultsHash(t: number): Promise<Hex32>;
  events(filter?: EventFilter): Promise<LedgerEvent[]>;
}

/**
 * `code` is the Solidity error name wherever the contracts have one (AlreadyEntered,
 * WrongStatus, OwnableUnauthorizedAccount...), so one set of messages serves both backends.
 */
export class LedgerError extends Error {
  constructor(
    readonly code: string,
    message: string = code,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = "LedgerError";
  }
}

// ------------------------------------------------------- argument checks
// Shared, so that a bad argument is refused identically by both backends.

const invalid = (what: string) => new LedgerError("InvalidArgument", `invalid ${what}`);

export function checkUint(v: unknown, max: number, what: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > max) throw invalid(what);
  return v;
}

export const checkId = (v: unknown, what = "id") => checkUint(v, 0xffffffff, what);
export const checkEntryIdx = (v: unknown) => checkUint(v, 0xffff, "entry index");
export const checkTime = (v: unknown, what: string) => checkUint(v, Number.MAX_SAFE_INTEGER, what);

export function checkHex32(v: unknown, what: string): Hex32 {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw invalid(what);
  return v.toLowerCase();
}

export function checkReason(v: unknown): string {
  if (typeof v !== "string" || v.length > MAX_REASON) throw invalid(`reason (at most ${MAX_REASON} characters)`);
  return v;
}

export function checkBatch<T>(v: unknown, max: number, item: (x: any) => T): T[] {
  if (!Array.isArray(v)) throw invalid("list");
  if (v.length > max) throw new LedgerError("BatchTooLarge", `at most ${max} per call`);
  return v.map(item);
}

export function checkKnockout(v: any): Knockout {
  if (typeof v !== "object" || v === null) throw invalid("knockout");
  return { entryIdx: checkEntryIdx(v.entryIdx), by: checkEntryIdx(v.by) };
}

export function checkFilter(v: unknown): EventFilter {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object") throw invalid("event filter");
  const f = v as EventFilter;
  const out: EventFilter = {};
  if (f.names !== undefined) {
    if (!Array.isArray(f.names) || !f.names.every((n) => LEDGER_EVENTS.includes(n))) throw invalid("event names");
    out.names = f.names;
  }
  if (f.tournamentId !== undefined) out.tournamentId = checkId(f.tournamentId, "tournament id");
  if (f.player !== undefined) out.player = checkHex32(f.player, "player id");
  if (f.afterSeq !== undefined) out.afterSeq = checkTime(f.afterSeq, "event sequence");
  return out;
}

/** The event names a filter can match, once its tournament and player conditions apply. */
export function matchingNames(f: EventFilter): LedgerEventName[] {
  let names: readonly LedgerEventName[] = f.names ?? LEDGER_EVENTS;
  if (f.tournamentId !== undefined) names = names.filter((n) => (TOURNAMENT_EVENTS as readonly string[]).includes(n));
  if (f.player !== undefined) names = names.filter((n) => (ENTRY_EVENTS as readonly string[]).includes(n));
  return [...names];
}
