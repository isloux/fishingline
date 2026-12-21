import { foldOrder, resultsHash, userIdFor } from "../ledger/hash";
import type { Step } from "../ledger/history";
import { eliminationOrder } from "../ledger/order";
import * as T from "../ledger/types";
import { checkUsername } from "../ledger/username";
import type { Db } from "./db";

const { EntryStatus, TournamentStatus, LedgerError } = T;

type TournamentRow = {
  id: number;
  season_id: number;
  confirmed_count: number;
  eliminated_count: number;
  status: T.TournamentStatus;
  late_reg_open: number;
  director: string;
  log_root: string;
  order_hash: string;
  results_hash: string;
};
type EntryRow = {
  entry_idx: number;
  player: string;
  registered_at: number;
  status: T.EntryStatus;
  elim_pos: number;
  eliminated_by: number;
};
type PlayerRow = {
  user_id: string;
  display_name: string;
  registered_at: number;
  active: number;
  superuser: number;
};

const now = () => Math.floor(Date.now() / 1000);

/**
 * TournamentManager and PlayerRegistry, on SQLite.
 *
 * Each write mirrors the Solidity function of the same name: the same checks, in the same
 * order, with the same error names. When a contract changes, change this with it;
 * test/backend/Parity.test.ts fails if they drift apart.
 *
 * An instance acts for one caller (`null` is a stranger), as msg.sender does on chain.
 * Establishing who that is belongs to auth.ts.
 */
export class SqliteLedger implements T.Ledger {
  readonly kind = "sqlite" as const;
  readonly maxBatch = 1000;

  constructor(
    private readonly db: Db,
    private readonly caller: T.Hex32 | null = null,
    private readonly clock: () => number = now,
    /** Rebuilding a past history: who acted is not checked, everything else is. */
    private readonly replaying = false
  ) {}

  /** The same ledger, acting for someone else. */
  as(caller: T.Hex32 | null): SqliteLedger {
    return new SqliteLedger(this.db, caller, this.clock, this.replaying);
  }

  // ------------------------------------------------------------- identity

  async me(): Promise<T.Me | null> {
    const p = this.caller && this.player(this.caller);
    return p ? { account: p.user_id, userId: p.user_id, isSuperuser: p.superuser === 1 } : null;
  }

  /** claimUsername. Not part of Ledger: auth.ts calls it with a hashed password. */
  createPlayer(username: string, passwordHash: string): T.Hex32 {
    const id = userIdFor(checkUsername(username));
    return this.write(() => {
      if (this.player(id)) throw new LedgerError("UsernameTaken");
      this.db
        .prepare("INSERT INTO players (user_id, display_name, registered_at, password_hash) VALUES (?, ?, ?, ?)")
        .run(id, username, this.clock(), passwordHash);
      this.emit("PlayerRegistered", { userId: id, account: id, displayName: username });
      return id;
    });
  }

  /** recoverAccount, with a new password where the contract takes a new address. */
  recoverPlayer(userId: T.Hex32, passwordHash: string, reason: string): void {
    this.write(() => {
      this.onlyOwner();
      this.resetPassword(userId, passwordHash, reason);
    });
  }

  /** As recoverPlayer, without the superuser check: for the command line only. */
  resetPassword(userId: T.Hex32, passwordHash: string, reason: string): void {
    const id = T.checkHex32(userId, "player id");
    const why = T.checkReason(reason);
    this.write(() => {
      if (!this.player(id)) throw new LedgerError("UnknownPlayer");
      this.db.prepare("UPDATE players SET password_hash = ? WHERE user_id = ?").run(passwordHash, id);
      this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
      this.emit("PlayerRecovered", { userId: id, previousAccount: id, newAccount: id, reason: why });
    });
  }

  async setActive(userId: T.Hex32, active: boolean) {
    const id = T.checkHex32(userId, "player id");
    this.write(() => {
      this.onlyOwner();
      if (!this.player(id)) throw new LedgerError("UnknownPlayer");
      this.db.prepare("UPDATE players SET active = ? WHERE user_id = ?").run(active === true ? 1 : 0, id);
      this.emit(active === true ? "PlayerReactivated" : "PlayerDeactivated", { userId: id });
    });
  }

  // -------------------------------------------------------------- seasons

  async createSeason(startsAt: number, endsAt: number) {
    T.checkTime(startsAt, "start time");
    T.checkTime(endsAt, "end time");
    return this.write(() => {
      this.onlyOwner();
      if (endsAt <= startsAt) throw new LedgerError("BadSchedule");
      const id = this.count("seasons");
      this.db.prepare("INSERT INTO seasons (id, starts_at, ends_at) VALUES (?, ?, ?)").run(id, startsAt, endsAt);
      this.emit("SeasonCreated", { seasonId: id, startsAt, endsAt });
      return id;
    });
  }

  async closeSeason(seasonId: number) {
    T.checkId(seasonId);
    this.write(() => {
      this.onlyOwner();
      const { changes } = this.db.prepare("UPDATE seasons SET open = 0 WHERE id = ?").run(seasonId);
      if (!changes) throw new LedgerError("UnknownSeason");
      this.emit("SeasonClosed", { seasonId });
    });
  }

  // ---------------------------------------------------------- tournaments

  async createTournament(seasonId: number, director: T.AccountId) {
    T.checkId(seasonId);
    return this.write(() => {
      this.onlyOwner();
      const season = this.db.prepare("SELECT open, ends_at FROM seasons WHERE id = ?").get(seasonId) as
        | { open: number; ends_at: number }
        | undefined;
      if (!season) throw new LedgerError("UnknownSeason");
      if (!season.open) throw new LedgerError("SeasonClosedError");
      if (this.clock() > season.ends_at) throw new LedgerError("SeasonEnded");
      const who = this.checkDirector(director);

      const id = this.count("tournaments");
      this.db
        .prepare(
          `INSERT INTO tournaments (id, season_id, director, log_root, order_hash, results_hash)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(id, seasonId, who, T.ZERO_HASH, T.ZERO_HASH, T.ZERO_HASH);
      this.db.prepare("UPDATE seasons SET tournament_count = tournament_count + 1 WHERE id = ?").run(seasonId);
      this.emit("TournamentCreated", { tournamentId: id, seasonId, director: who });
      return id;
    });
  }

  async setDirector(t: number, director: T.AccountId) {
    T.checkId(t);
    this.write(() => {
      this.onlyOwner();
      const who = this.checkDirector(director);
      this.inStatus(this.get(t), TournamentStatus.Registering, TournamentStatus.Running);
      this.update(t, { director: who });
      this.emit("DirectorChanged", { tournamentId: t, director: who });
    });
  }

  async startTournament(t: number) {
    T.checkId(t);
    this.write(() => {
      const tn = this.onlyDirector(t);
      this.inStatus(tn, TournamentStatus.Registering);
      const { ends_at } = this.db.prepare("SELECT ends_at FROM seasons WHERE id = ?").get(tn.season_id) as {
        ends_at: number;
      };
      if (this.clock() > ends_at) throw new LedgerError("SeasonEnded");
      this.update(t, { status: TournamentStatus.Running });
      this.emit("TournamentStarted", { tournamentId: t });
    });
  }

  async closeLateReg(t: number) {
    T.checkId(t);
    this.write(() => {
      const tn = this.onlyDirector(t);
      this.inStatus(tn, TournamentStatus.Running);
      if (!tn.late_reg_open) throw new LedgerError("LateRegHasClosed");
      this.update(t, { late_reg_open: 0 });
      this.emit("LateRegClosed", { tournamentId: t, confirmedCount: tn.confirmed_count });
    });
  }

  async cancelTournament(t: number, reason: string) {
    T.checkId(t);
    const why = T.checkReason(reason);
    this.write(() => {
      const tn = this.get(t);
      if (!this.isOwner() && tn.director !== this.caller) throw new LedgerError("NotDirector");
      this.inStatus(tn, TournamentStatus.Registering, TournamentStatus.Running);
      this.update(t, { status: TournamentStatus.Cancelled });
      this.emit("TournamentCancelled", { tournamentId: t, reason: why });
    });
  }

  // --------------------------------------------------------- registration

  async register(t: number) {
    T.checkId(t);
    return this.write(() => {
      const tn = this.get(t);
      this.inStatus(tn, TournamentStatus.Registering, TournamentStatus.Running);
      if (!tn.late_reg_open) throw new LedgerError("LateRegHasClosed");

      const p = this.caller && this.player(this.caller);
      if (!p) throw new LedgerError("NotRegisteredPlayer");
      if (!p.active && !this.replaying) throw new LedgerError("PlayerInactive");
      // One entry per player: whoever withdrew or was a no-show takes theirs back.
      const old = this.db
        .prepare("SELECT * FROM entries WHERE tournament_id = ? AND player = ? ORDER BY entry_idx DESC LIMIT 1")
        .get(t, p.user_id) as EntryRow | undefined;
      let idx: number;
      if (old) {
        if (old.status !== EntryStatus.Withdrawn && old.status !== EntryStatus.NoShow) {
          throw new LedgerError("AlreadyEntered");
        }
        idx = old.entry_idx;
        this.db
          .prepare("UPDATE entries SET status = ?, registered_at = ? WHERE tournament_id = ? AND entry_idx = ?")
          .run(EntryStatus.Registered, this.clock(), t, idx);
      } else {
        idx = this.entryCount(t);
        if (idx >= T.NO_ELIMINATOR) throw new LedgerError("FieldFull");
        this.db
          .prepare(
            `INSERT INTO entries (tournament_id, entry_idx, player, registered_at, status, eliminated_by)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(t, idx, p.user_id, this.clock(), EntryStatus.Registered, T.NO_ELIMINATOR);
      }
      this.update(t, { confirmed_count: tn.confirmed_count + 1 });
      this.emit("Registered", { tournamentId: t, entryIdx: idx, player: p.user_id });
      return idx;
    });
  }

  async withdraw(t: number) {
    T.checkId(t);
    this.write(() => {
      const tn = this.get(t);
      this.inStatus(tn, TournamentStatus.Registering);
      const p = this.caller && this.player(this.caller);
      if (!p) throw new LedgerError("NotRegisteredPlayer");
      const idx = this.activeEntry(t, p.user_id);
      if (idx === null) throw new LedgerError("NoActiveEntry");

      this.setEntryStatus(t, idx, EntryStatus.Withdrawn);
      this.update(t, { confirmed_count: tn.confirmed_count - 1 });
      this.emit("Withdrawn", { tournamentId: t, entryIdx: idx, player: p.user_id });
    });
  }

  async markNoShow(t: number, entryIdxs: number[]) {
    T.checkId(t);
    const idxs = T.checkBatch(entryIdxs, this.maxBatch, T.checkEntryIdx);
    this.write(() => {
      const tn = this.onlyDirector(t);
      this.inStatus(tn, TournamentStatus.Running);
      if (!tn.late_reg_open) throw new LedgerError("LateRegHasClosed");
      if (!idxs.length) throw new LedgerError("EmptyBatch");

      let confirmed = tn.confirmed_count;
      for (const idx of idxs) {
        const e = this.entry(t, idx);
        if (!e) throw new LedgerError("BadEntryIndex");
        if (e.status !== EntryStatus.Registered) throw new LedgerError("EntryNotActive");
        const credited = this.db
          .prepare("SELECT 1 FROM entries WHERE tournament_id = ? AND eliminated_by = ?")
          .get(t, idx);
        if (credited) throw new LedgerError("HasKnockouts");
        if (confirmed < tn.eliminated_count + 2) throw new LedgerError("WouldLeaveNoSurvivor");

        this.setEntryStatus(t, idx, EntryStatus.NoShow);
        confirmed--;
        this.emit("NoShowRemoved", { tournamentId: t, entryIdx: idx, player: e.player });
      }
      this.update(t, { confirmed_count: confirmed });
    });
  }

  // --------------------------------------------------------- eliminations

  async eliminate(t: number, knockouts: T.Knockout[]) {
    T.checkId(t);
    const busts = T.checkBatch(knockouts, this.maxBatch, T.checkKnockout);
    this.write(() => {
      const tn = this.onlyDirector(t);
      this.inStatus(tn, TournamentStatus.Running);
      if (!busts.length) throw new LedgerError("EmptyBatch");

      const record = this.db.prepare(
        "UPDATE entries SET status = ?, elim_pos = ?, eliminated_by = ? WHERE tournament_id = ? AND entry_idx = ?"
      );
      let count = tn.eliminated_count;
      for (const { entryIdx: idx, by } of busts) {
        const e = this.entry(t, idx);
        if (!e) throw new LedgerError("BadEntryIndex");
        if (e.status !== EntryStatus.Registered) throw new LedgerError("EntryNotActive");
        if (by !== T.NO_ELIMINATOR) {
          if (by === idx) throw new LedgerError("SelfElimination");
          const killer = this.entry(t, by);
          if (!killer || (killer.status !== EntryStatus.Registered && killer.status !== EntryStatus.Eliminated)) {
            throw new LedgerError("BadEliminator");
          }
        }
        if (count + 2 > tn.confirmed_count) throw new LedgerError("WouldLeaveNoSurvivor");

        count++;
        record.run(EntryStatus.Eliminated, count, by, t, idx);
        this.emit("Eliminated", { tournamentId: t, entryIdx: idx, player: e.player, elimPos: count, eliminatedBy: by });
      }
      this.update(t, { eliminated_count: count, order_hash: foldOrder(busts, tn.order_hash) });
    });
  }

  async undoElimination(t: number) {
    T.checkId(t);
    this.write(() => {
      const tn = this.onlyDirector(t);
      this.inStatus(tn, TournamentStatus.Running);
      const count = tn.eliminated_count;
      if (!count) throw new LedgerError("NothingToUndo");

      const out = this.db
        .prepare("SELECT * FROM entries WHERE tournament_id = ? AND elim_pos > 0 ORDER BY elim_pos")
        .all(t) as EntryRow[];
      const last = out.pop()!;
      this.db
        .prepare(
          "UPDATE entries SET status = ?, elim_pos = 0, eliminated_by = ? WHERE tournament_id = ? AND entry_idx = ?"
        )
        .run(EntryStatus.Registered, T.NO_ELIMINATOR, t, last.entry_idx);
      const before = foldOrder(out.map((e) => ({ entryIdx: e.entry_idx, by: e.eliminated_by })));
      this.update(t, { eliminated_count: count - 1, order_hash: before });
      this.emit("EliminationUndone", { tournamentId: t, entryIdx: last.entry_idx, player: last.player, elimPos: count });
    });
  }

  async finish(t: number, logRoot: T.Hex32) {
    T.checkId(t);
    const root = T.checkHex32(logRoot, "log root");
    this.write(() => {
      const tn = this.onlyDirector(t);
      this.inStatus(tn, TournamentStatus.Running);
      if (tn.late_reg_open) throw new LedgerError("LateRegStillOpen");
      if (tn.eliminated_count + 1 !== tn.confirmed_count) throw new LedgerError("NotFinished");
      this.update(t, { log_root: root, status: TournamentStatus.Finished });
      this.emit("ResultsFinalized", { tournamentId: t, logRoot: root });
    });
  }

  async lockResults(t: number) {
    T.checkId(t);
    this.write(() => {
      this.onlyOwner();
      const tn = this.get(t);
      this.inStatus(tn, TournamentStatus.Finished);
      const hash = resultsHash(t, tn.confirmed_count, tn.order_hash);
      this.update(t, { results_hash: hash, status: TournamentStatus.Locked });
      this.emit("ResultsLocked", { tournamentId: t, resultsHash: hash, logRoot: tn.log_root });
    });
  }

  /** One step of an imported history. For swap.ts, on an instance made for replaying. */
  async replay(s: Step): Promise<void> {
    if (!this.replaying) throw new LedgerError("NotImporting");
    switch (s.action) {
      case "CreateSeason":
        return void (await this.createSeason(s.startsAt, s.endsAt));
      case "CloseSeason":
        return this.closeSeason(s.seasonId);
      case "CreateTournament":
        return void (await this.createTournament(s.seasonId, s.director));
      case "SetDirector":
        return this.setDirector(s.tournamentId, s.director);
      case "Start":
        return this.startTournament(s.tournamentId);
      case "CloseLateReg":
        return this.closeLateReg(s.tournamentId);
      case "Cancel":
        return this.cancelTournament(s.tournamentId, s.reason);
      case "Register":
        return void (await this.as(s.player).register(s.tournamentId));
      case "Withdraw":
        return this.as(s.player).withdraw(s.tournamentId);
      case "NoShow":
        return this.markNoShow(s.tournamentId, [s.entryIdx]);
      case "Eliminate":
        return this.eliminate(s.tournamentId, [{ entryIdx: s.entryIdx, by: s.by }]);
      case "Undo": {
        // On chain the entry is part of the call; here it has to be compared.
        const last = eliminationOrder(await this.allEntries(s.tournamentId)).pop();
        if (last && last.entryIdx !== s.entryIdx) throw new LedgerError("NotLatestElimination");
        return this.undoElimination(s.tournamentId);
      }
      case "Finish":
        return this.finish(s.tournamentId, s.logRoot);
      case "Lock":
        return this.lockResults(s.tournamentId);
    }
  }

  // ---------------------------------------------------------------- views

  async playerOf(userId: T.Hex32): Promise<T.Player | null> {
    const p = this.player(T.checkHex32(userId, "player id"));
    return p
      ? {
          userId: p.user_id,
          account: p.user_id,
          displayName: p.display_name,
          registeredAt: p.registered_at,
          active: p.active === 1,
        }
      : null;
  }

  async seasonCount() {
    return this.count("seasons");
  }

  async season(seasonId: number): Promise<T.Season | null> {
    const s = this.db.prepare("SELECT * FROM seasons WHERE id = ?").get(T.checkId(seasonId)) as any;
    return s
      ? {
          id: s.id,
          startsAt: s.starts_at,
          endsAt: s.ends_at,
          tournamentCount: s.tournament_count,
          open: s.open === 1,
        }
      : null;
  }

  async tournamentCount() {
    return this.count("tournaments");
  }

  async tournament(t: number): Promise<T.Tournament | null> {
    const tn = this.find(T.checkId(t));
    return tn
      ? {
          id: tn.id,
          seasonId: tn.season_id,
          confirmedCount: tn.confirmed_count,
          eliminatedCount: tn.eliminated_count,
          status: tn.status,
          lateRegOpen: tn.late_reg_open === 1,
          director: tn.director,
          logRoot: tn.log_root,
          orderHash: tn.order_hash,
          resultsHash: tn.results_hash,
        }
      : null;
  }

  async allEntries(t: number): Promise<T.Entry[]> {
    const rows = this.db
      .prepare("SELECT * FROM entries WHERE tournament_id = ? ORDER BY entry_idx")
      .all(T.checkId(t)) as EntryRow[];
    return rows.map((e) => ({
      entryIdx: e.entry_idx,
      player: e.player,
      registeredAt: e.registered_at,
      status: e.status,
      elimPos: e.elim_pos,
      eliminatedBy: e.eliminated_by,
    }));
  }

  async activeEntryOf(t: number, player: T.Hex32) {
    return this.activeEntry(T.checkId(t), T.checkHex32(player, "player id"));
  }

  async placeOf(t: number, entryIdx: number) {
    T.checkEntryIdx(entryIdx);
    const tn = this.get(T.checkId(t));
    const e = this.entry(t, entryIdx);
    if (!e) throw new LedgerError("BadEntryIndex");
    if (e.elim_pos) return tn.confirmed_count - (e.elim_pos - 1);
    const decided = tn.status === TournamentStatus.Finished || tn.status === TournamentStatus.Locked;
    return decided && e.status === EntryStatus.Registered ? 1 : 0;
  }

  async computeResultsHash(t: number) {
    const tn = this.get(T.checkId(t));
    return resultsHash(t, tn.confirmed_count, tn.order_hash);
  }

  async events(filter?: T.EventFilter): Promise<T.LedgerEvent[]> {
    const f = T.checkFilter(filter);
    const names = T.matchingNames(f);
    const where = [`name IN (${names.map(() => "?").join(",")})`];
    const params: unknown[] = [...names];
    const and = (sql: string, v: unknown) => {
      if (v === undefined) return;
      where.push(sql);
      params.push(v);
    };
    and("tournament_id = ?", f.tournamentId);
    and("player = ?", f.player);
    and("seq > ?", f.afterSeq);
    const rows = this.db
      .prepare(`SELECT seq, at, name, args FROM events WHERE ${where.join(" AND ")} ORDER BY seq`)
      .all(...params) as { seq: number; at: number; name: T.LedgerEventName; args: string }[];
    return rows.map((r) => ({ ...r, args: JSON.parse(r.args) }));
  }

  // ------------------------------------------------------------- plumbing

  /** Checks, state and events commit together or not at all, like a transaction on chain. */
  private write<R>(body: () => R): R {
    return this.db.inTransaction ? body() : this.db.transaction(body).immediate();
  }

  private emit(name: T.LedgerEventName, args: T.LedgerEvent["args"]) {
    this.db
      .prepare("INSERT INTO events (at, name, tournament_id, player, args) VALUES (?, ?, ?, ?, ?)")
      .run(this.clock(), name, args.tournamentId ?? null, args.player ?? null, JSON.stringify(args));
  }

  private isOwner(): boolean {
    return this.replaying || (!!this.caller && this.player(this.caller)?.superuser === 1);
  }
  private onlyOwner() {
    if (!this.isOwner()) throw new LedgerError("OwnableUnauthorizedAccount");
  }
  private onlyDirector(t: number): TournamentRow {
    const tn = this.get(t);
    if (tn.director !== this.caller && !this.replaying) throw new LedgerError("NotDirector");
    return tn;
  }
  private checkDirector(v: unknown): T.Hex32 {
    if (!v) throw new LedgerError("NotDirector");
    const id = T.checkHex32(v, "director");
    // On chain any address will do. Here a director must be able to sign in.
    if (!this.player(id)) throw new LedgerError("UnknownPlayer");
    return id;
  }
  private inStatus(tn: TournamentRow, ...allowed: T.TournamentStatus[]) {
    if (!allowed.includes(tn.status)) throw new LedgerError("WrongStatus");
  }

  private player(id: string): PlayerRow | undefined {
    return this.db
      .prepare("SELECT user_id, display_name, registered_at, active, superuser FROM players WHERE user_id = ?")
      .get(id) as PlayerRow | undefined;
  }
  private find(t: number): TournamentRow | undefined {
    return this.db.prepare("SELECT * FROM tournaments WHERE id = ?").get(t) as TournamentRow | undefined;
  }
  private get(t: number): TournamentRow {
    const tn = this.find(t);
    if (!tn) throw new LedgerError("UnknownTournament");
    return tn;
  }
  private entry(t: number, idx: number): EntryRow | undefined {
    return this.db.prepare("SELECT * FROM entries WHERE tournament_id = ? AND entry_idx = ?").get(t, idx) as
      | EntryRow
      | undefined;
  }
  private activeEntry(t: number, player: string): number | null {
    const row = this.db
      .prepare("SELECT entry_idx FROM entries WHERE tournament_id = ? AND player = ? AND status = 1")
      .get(t, player) as { entry_idx: number } | undefined;
    return row ? row.entry_idx : null;
  }
  private count(table: "seasons" | "tournaments"): number {
    return (this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  }
  private entryCount(t: number): number {
    return (this.db.prepare("SELECT count(*) AS n FROM entries WHERE tournament_id = ?").get(t) as { n: number }).n;
  }
  private setEntryStatus(t: number, idx: number, status: T.EntryStatus) {
    this.db.prepare("UPDATE entries SET status = ? WHERE tournament_id = ? AND entry_idx = ?").run(status, t, idx);
  }
  private update(t: number, set: Partial<Omit<TournamentRow, "id">>) {
    const cols = Object.keys(set); // column names come from the calls above, never from input
    this.db
      .prepare(`UPDATE tournaments SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
      .run(...Object.values(set), t);
  }
}
