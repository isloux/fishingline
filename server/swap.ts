import "./nodeVersion";
import Database from "better-sqlite3";
import { chmodSync, existsSync } from "fs";
import { stepOf } from "../ledger/history";
import type { LedgerEvent } from "../ledger/types";
import { LedgerError } from "../ledger/types";
import { verifyTournament } from "../ledger/verify";
import type { Db } from "./db";
import { EVENT_TRIGGERS } from "./schema";
import { SqliteLedger } from "./sqliteLedger";

type EventRow = { seq: number; at: number; name: string; args: string };
const EVENTS = "SELECT seq, at, name, args FROM events ORDER BY seq";
const DROP_TRIGGERS = "DROP TRIGGER IF EXISTS events_no_update; DROP TRIGGER IF EXISTS events_no_delete;";

const isTournamentEvent = (e: EventRow) => !e.name.startsWith("Player");
const parse = (r: EventRow): LedgerEvent => ({ seq: r.seq, at: r.at, name: r.name as any, args: JSON.parse(r.args) });

/** Copies the live database, safely while the server runs. */
export async function backup(db: Db, file: string, editable = false): Promise<void> {
  if (existsSync(file)) throw new Error(`${file} already exists`);
  await db.backup(file);
  chmodSync(file, 0o600);
  if (!editable) return;
  const copy = new Database(file);
  try {
    copy.pragma("journal_mode = DELETE"); // one self-contained file
    copy.exec(`${DROP_TRIGGERS}
      CREATE TABLE edit_base AS SELECT coalesce(max(seq), 0) AS seq FROM events;`);
  } finally {
    copy.close();
  }
}

export interface SwapResult {
  tournaments: number;
  events: number;
  /** One line per change, for a person to check. */
  changes: string[];
}

/**
 * Replaces the seasons, tournaments and history of the live database with those of an
 * edited backup, in one transaction: the running server sees the old version or the new.
 *
 * Only the file's `events` table is used. Everything else is rebuilt from it under the
 * live rules, so a history that breaks them is refused and nothing changes. Players,
 * passwords, superuser rights and sessions always stay as they are live.
 */
export async function swap(
  db: Db,
  file: string,
  opts: { apply?: boolean; discardNewer?: boolean } = {}
): Promise<SwapResult> {
  const edited = new Database(file, { readonly: true, fileMustExist: true });
  let events: EventRow[];
  let base: number;
  let tables: string;
  try {
    if (edited.pragma("integrity_check", { simple: true }) !== "ok") throw new Error(`${file} is damaged`);
    const marked = edited.prepare("SELECT 1 FROM sqlite_master WHERE name = 'edit_base'").get();
    events = edited.prepare(EVENTS).all() as EventRow[];
    base = marked
      ? (edited.prepare("SELECT seq FROM edit_base").get() as { seq: number }).seq
      : events.reduce((m, e) => Math.max(m, e.seq), 0);
    tables = derived(edited);
  } finally {
    edited.close();
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const live = db.prepare(EVENTS).all() as EventRow[];
    const newer = live.filter((e) => e.seq > base);
    const lost = newer.filter(isTournamentEvent);
    if (lost.length && !opts.discardNewer) {
      throw new Error(
        `${lost.length} tournament event(s) were recorded since this backup, and would be lost. ` +
          "Start again from a new backup, or add --discard-newer"
      );
    }
    const before = derived(db);

    db.exec(`${DROP_TRIGGERS} DELETE FROM entries; DELETE FROM tournaments; DELETE FROM seasons; DELETE FROM events;`);
    // New sign-ups are kept: their accounts are.
    const history = [...inOrder(events, base), ...newer.filter((e) => !isTournamentEvent(e))];
    const insert = db.prepare("INSERT INTO events (at, name, args) VALUES (?, ?, ?)");
    let at = 0;
    const ledger = new SqliteLedger(db, null, () => at, true);
    for (const row of history) {
      at = row.at;
      try {
        const step = stepOf(parse(row));
        if (step) await ledger.replay(step);
        else if (!isTournamentEvent(row)) insert.run(row.at, row.name, row.args);
        else throw new Error("unknown event");
      } catch (e: any) {
        const why = e instanceof LedgerError ? e.code : e.message;
        throw new Error(`event ${row.seq} (${row.name} ${row.args}) is not possible: ${why}`);
      }
    }
    db.exec(EVENT_TRIGGERS);

    const rebuilt = derived(db);
    if (tables !== before && tables !== rebuilt && !lost.length) {
      throw new Error("the seasons, tournaments or entries table was edited: edit the events table, the rest follows");
    }
    const tournaments = await ledger.tournamentCount();
    for (let t = 0; t < tournaments; t++) {
      const { ok, problems } = await verifyTournament(ledger, t);
      if (!ok) throw new Error(`tournament ${t}: ${problems.join("; ")}`);
    }
    if ((db.pragma("foreign_key_check") as unknown[]).length) throw new Error("broken references between tables");

    db.exec(opts.apply ? "COMMIT" : "ROLLBACK");
    return { tournaments, events: history.length, changes: diff(live, history) };
  } catch (e) {
    if (db.inTransaction) db.exec("ROLLBACK");
    throw e;
  }
}

/** Added events go where their time puts them; the others keep their order. */
function inOrder(events: EventRow[], base: number): EventRow[] {
  const out = events.filter((e) => e.seq <= base);
  for (const e of events.filter((x) => x.seq > base)) {
    const i = out.findIndex((x) => x.at > e.at);
    out.splice(i < 0 ? out.length : i, 0, e);
  }
  return out;
}

const derived = (db: Db): string =>
  JSON.stringify(
    [
      "SELECT * FROM seasons ORDER BY id",
      "SELECT * FROM tournaments ORDER BY id",
      "SELECT * FROM entries ORDER BY tournament_id, entry_idx",
    ].map((sql) => db.prepare(sql).all())
  );

function diff(before: EventRow[], after: EventRow[]): string[] {
  const text = (e: EventRow) => `${new Date(e.at * 1000).toISOString()} ${e.name} ${JSON.stringify(stepOf(parse(e)))}`;
  const count = (rows: EventRow[]) => {
    const m = new Map<string, number>();
    for (const e of rows.filter(isTournamentEvent)) m.set(text(e), (m.get(text(e)) ?? 0) + 1);
    return m;
  };
  const [a, b] = [count(before), count(after)];
  const only = (x: Map<string, number>, y: Map<string, number>, sign: string) =>
    [...x].flatMap(([k, n]) => Array<string>(Math.max(0, n - (y.get(k) ?? 0))).fill(`${sign} ${k}`));
  const changes = [...only(a, b, "-"), ...only(b, a, "+")];
  const order = (rows: EventRow[]) => rows.filter(isTournamentEvent).map(text).join("\n");
  return changes.length || order(before) === order(after) ? changes : ["the same events, in another order"];
}
