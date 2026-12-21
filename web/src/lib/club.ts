import { EntryStatus, NO_ELIMINATOR, TournamentStatus, type Knockout, type LedgerEvent } from "$ledger/types";
import { pointsFor, type Points } from "./points";

/** Everything the app shows, worked out from the event history alone. */
export interface Club {
  players: Map<string, Person>;
  seasons: Season[];
  tournaments: Tournament[];
}
export interface Person {
  id: string;
  name: string;
  account: string;
  active: boolean;
}
export interface Season {
  id: number;
  startsAt: number;
  endsAt: number;
  open: boolean;
}
export interface Entry {
  idx: number;
  player: string;
  status: EntryStatus;
  by: number;
}
export interface Tournament {
  id: number;
  seasonId: number;
  director: string;
  status: TournamentStatus;
  lateRegOpen: boolean;
  createdAt: number;
  startedAt: number | null;
  /** Rank by start date within the season; null before the start. */
  number: number | null;
  cancelReason: string;
  entries: Entry[];
  /** Who went out, first to last. */
  order: Knockout[];
}

export function buildClub(events: LedgerEvent[]): Club {
  const club: Club = { players: new Map(), seasons: [], tournaments: [] };
  for (const { name, at, args } of events) {
    const n = (k: string) => Number(args[k]);
    const s = (k: string) => String(args[k]);
    const t = club.tournaments[n("tournamentId")];
    const entry = t?.entries[n("entryIdx")];
    const person = club.players.get(s("userId"));
    switch (name) {
      case "PlayerRegistered":
        club.players.set(s("userId"), { id: s("userId"), name: s("displayName"), account: s("account"), active: true });
        break;
      case "PlayerRecovered":
        if (person) person.account = s("newAccount");
        break;
      case "PlayerDeactivated":
      case "PlayerReactivated":
        if (person) person.active = name === "PlayerReactivated";
        break;
      case "SeasonCreated":
        club.seasons[n("seasonId")] = { id: n("seasonId"), startsAt: n("startsAt"), endsAt: n("endsAt"), open: true };
        break;
      case "SeasonClosed":
        club.seasons[n("seasonId")].open = false;
        break;
      case "TournamentCreated":
        club.tournaments[n("tournamentId")] = {
          id: n("tournamentId"),
          seasonId: n("seasonId"),
          director: s("director"),
          status: TournamentStatus.Registering,
          lateRegOpen: true,
          createdAt: at,
          startedAt: null,
          number: null,
          cancelReason: "",
          entries: [],
          order: [],
        };
        break;
      case "DirectorChanged":
        t.director = s("director");
        break;
      case "TournamentStarted":
        t.status = TournamentStatus.Running;
        t.startedAt = at;
        break;
      case "LateRegClosed":
        t.lateRegOpen = false;
        break;
      case "TournamentCancelled":
        t.status = TournamentStatus.Cancelled;
        t.cancelReason = s("reason");
        break;
      case "Registered":
        t.entries[n("entryIdx")] = {
          idx: n("entryIdx"),
          player: s("player"),
          status: EntryStatus.Registered,
          by: NO_ELIMINATOR,
        };
        break;
      case "Withdrawn":
        entry.status = EntryStatus.Withdrawn;
        break;
      case "NoShowRemoved":
        entry.status = EntryStatus.NoShow;
        break;
      case "Eliminated":
        entry.status = EntryStatus.Eliminated;
        entry.by = n("eliminatedBy");
        t.order.push({ entryIdx: entry.idx, by: entry.by });
        break;
      case "EliminationUndone":
        entry.status = EntryStatus.Registered;
        entry.by = NO_ELIMINATOR;
        t.order.pop();
        break;
      case "ResultsFinalized":
        t.status = TournamentStatus.Finished;
        break;
      case "ResultsLocked":
        t.status = TournamentStatus.Locked;
        break;
    }
  }
  for (const season of club.seasons) {
    club.tournaments
      .filter((t) => t.seasonId === season.id && t.startedAt !== null)
      .sort((a, b) => a.startedAt! - b.startedAt! || a.id - b.id)
      .forEach((t, i) => (t.number = i + 1));
  }
  return club;
}

/** True when `next` starts the history over: a corrected version was put in place. */
export function restarts(known: LedgerEvent[], next: LedgerEvent[]): boolean {
  const key = (e: LedgerEvent) =>
    e.name === "PlayerRegistered" ? `p${e.args.userId}` : e.name === "SeasonCreated" ? `s${e.args.seasonId}` : null;
  const seen = new Set(known.map(key));
  return next.some((e) => key(e) !== null && seen.has(key(e)));
}

export interface Result {
  entry: Entry;
  /** 0 while still playing. */
  place: number;
  knockouts: number;
  points: Points | null;
}

export const inField = (e: Entry) => e.status === EntryStatus.Registered || e.status === EntryStatus.Eliminated;
export const isDecided = (t: Tournament) =>
  t.status === TournamentStatus.Finished || t.status === TournamentStatus.Locked;

/** Best place first; those still playing on top. Points only once it is decided. */
export function results(t: Tournament): Result[] {
  const field = t.entries.filter(inField);
  const position = new Map(t.order.map((o, i) => [o.entryIdx, i]));
  return field
    .map((entry) => {
      const out = position.get(entry.idx);
      const place = out !== undefined ? field.length - out : isDecided(t) ? 1 : 0;
      const knockouts = t.order.filter((o) => o.by === entry.idx).length;
      return { entry, place, knockouts, points: isDecided(t) ? pointsFor(place, field.length, knockouts) : null };
    })
    .sort((a, b) => a.place - b.place || a.entry.idx - b.entry.idx);
}

export interface Ranked {
  rank: number;
  player: string;
  points: number;
  played: number;
  wins: number;
  knockouts: number;
  best: number;
  /** Ranks gained (or lost, below 0) in the latest locked tournament. */
  trend: number;
}

/** Only locked results count. Equal points share a rank. */
export function ranking(tournaments: Tournament[]): Ranked[] {
  const locked = tournaments
    .filter((x) => x.status === TournamentStatus.Locked)
    .sort((a, b) => a.startedAt! - b.startedAt! || a.id - b.id);
  const all = new Map<string, Ranked>();
  const before = new Map<string, number>();
  for (const t of locked) {
    if (t === locked.at(-1)) for (const [player, row] of all) before.set(player, row.points);
    for (const r of results(t)) {
      const player = r.entry.player;
      const row = all.get(player) ?? { rank: 0, player, points: 0, played: 0, wins: 0, knockouts: 0, best: Infinity, trend: 0 };
      row.points += r.points!.total;
      row.played += 1;
      row.wins += r.place === 1 ? 1 : 0;
      row.knockouts += r.knockouts;
      row.best = Math.min(row.best, r.place);
      all.set(player, row);
    }
  }
  const rows = [...all.values()].sort((a, b) => b.points - a.points);
  rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1].points === r.points ? rows[i - 1].rank : i + 1));
  if (locked.length > 1) {
    const old = (r: Ranked) => before.get(r.player) ?? 0;
    for (const r of rows) r.trend = 1 + rows.filter((x) => old(x) > old(r)).length - r.rank;
  }
  return rows;
}
