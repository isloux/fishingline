import * as T from "../types";

export interface HttpLedgerOptions {
  /** Base of the server's API. Same-origin by default, which is what its cookies need. */
  apiUrl?: string;
  /** Replaceable for tests and scripts. */
  fetch?: typeof fetch;
}

/** The SQLite backend, over HTTP. The session lives in a cookie scripts cannot read. */
export class HttpLedger implements T.Ledger {
  readonly kind = "sqlite" as const;
  readonly maxBatch = 1000;

  private readonly base: string;
  private readonly fetch: typeof fetch;

  constructor(opts: HttpLedgerOptions = {}) {
    this.base = (opts.apiUrl ?? "/api").replace(/\/+$/, "");
    this.fetch = opts.fetch ?? ((input, init) => fetch(input, init));
  }

  // ------------------------------------------------------------- identity

  /** Creates an identity and signs in. The counterpart of ContractLedger.claimUsername. */
  signUp(username: string, password: string): Promise<T.Hex32> {
    return this.post("auth/signup", { username, password });
  }
  signIn(username: string, password: string): Promise<T.Hex32> {
    return this.post("auth/login", { username, password });
  }
  signOut(): Promise<void> {
    return this.post("auth/logout", {});
  }
  /** Signs out every other session. */
  changePassword(current: string, next: string): Promise<void> {
    return this.post("auth/password", { current, next });
  }
  /** Superuser only: sets a new password, for a player who lost theirs. */
  recoverAccount(userId: T.Hex32, newPassword: string, reason: string): Promise<void> {
    return this.post("auth/recover", { userId, newPassword, reason });
  }

  // --------------------------------------------------------------- ledger

  me = () => this.call<T.Me | null>("me");
  register = (t: number) => this.call<number>("register", t);
  withdraw = (t: number) => this.call<void>("withdraw", t);
  startTournament = (t: number) => this.call<void>("startTournament", t);
  closeLateReg = (t: number) => this.call<void>("closeLateReg", t);
  markNoShow = (t: number, entryIdxs: number[]) => this.call<void>("markNoShow", t, entryIdxs);
  eliminate = (t: number, busts: T.Knockout[]) => this.call<void>("eliminate", t, busts);
  undoElimination = (t: number) => this.call<void>("undoElimination", t);
  finish = (t: number, logRoot: T.Hex32) => this.call<void>("finish", t, logRoot);
  cancelTournament = (t: number, reason: string) => this.call<void>("cancelTournament", t, reason);
  createSeason = (startsAt: number, endsAt: number) => this.call<number>("createSeason", startsAt, endsAt);
  closeSeason = (seasonId: number) => this.call<void>("closeSeason", seasonId);
  createTournament = (seasonId: number, director: T.AccountId) =>
    this.call<number>("createTournament", seasonId, director);
  setDirector = (t: number, director: T.AccountId) => this.call<void>("setDirector", t, director);
  lockResults = (t: number) => this.call<void>("lockResults", t);
  amend = (t: number, hash: T.Hex32, reason: string) => this.call<void>("amend", t, hash, reason);
  setActive = (userId: T.Hex32, active: boolean) => this.call<void>("setActive", userId, active);
  playerOf = (userId: T.Hex32) => this.call<T.Player | null>("playerOf", userId);
  seasonCount = () => this.call<number>("seasonCount");
  season = (seasonId: number) => this.call<T.Season | null>("season", seasonId);
  tournamentCount = () => this.call<number>("tournamentCount");
  tournament = (t: number) => this.call<T.Tournament | null>("tournament", t);
  allEntries = (t: number) => this.call<T.Entry[]>("allEntries", t);
  activeEntryOf = (t: number, player: T.Hex32) => this.call<number | null>("activeEntryOf", t, player);
  placeOf = (t: number, entryIdx: number) => this.call<number>("placeOf", t, entryIdx);
  computeResultsHash = (t: number) => this.call<T.Hex32>("computeResultsHash", t);
  events = (filter: T.EventFilter = {}) => this.call<T.LedgerEvent[]>("events", filter);

  // ------------------------------------------------------------- plumbing

  private call<R>(method: string, ...args: unknown[]): Promise<R> {
    return this.post(`ledger/${method}`, { args });
  }

  private async post(path: string, body: unknown): Promise<any> {
    let status = 0;
    let reply: any;
    try {
      const res = await this.fetch(`${this.base}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      status = res.status;
      reply = await res.json();
    } catch (e) {
      throw new T.LedgerError("BackendError", status ? `unreadable reply (HTTP ${status})` : "server unreachable", {
        cause: e,
      });
    }
    if (reply?.error) throw new T.LedgerError(reply.error.code, reply.error.message);
    // JSON has no undefined: a void result arrives as null.
    return reply.result;
  }
}
