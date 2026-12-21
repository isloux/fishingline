import { describe, expect, it } from "vitest";
import type { LedgerEvent } from "$ledger/types";
import { buildClub, ranking, restarts, results } from "./club";
import { DEFAULT_LEVELS, format, following, jump, newClock, preceding, remaining, settle, toggle, untilBreak, validClock } from "./clock";
import { reconcile } from "./pending";
import { coefficient, pointsFor } from "./points";
import { arrange, moved, reachedFinal, samePlayers, type Seat } from "./seating";

describe("points", () => {
  it("follows the club's formula", () => {
    expect(pointsFor(1, 20, 3)).toEqual({ place: 400, itm: 5, finalTable: 5, knockouts: 15, total: 425 });
    expect(pointsFor(2, 20, 0).total).toBe(285 + 10);
    expect(pointsFor(3, 20, 0).total).toBe(216 + 10);
    expect(pointsFor(5, 20, 0)).toMatchObject({ place: 160, itm: 0, finalTable: 5 });
    expect(pointsFor(10, 20, 1)).toMatchObject({ place: 55, finalTable: 0, total: 60 });
    expect([14, 15, 40].map(coefficient)).toEqual([0.1, 0.1, 0.1]);
  });
});

let seq = 0;
const ev = (name: string, args: Record<string, string | number> = {}, at = 100): LedgerEvent =>
  ({ seq: ++seq, at, name, args }) as LedgerEvent;

/** Three players; the entries named go out in turn, each by entry 0. */
function game(t: number, at: number, outs: number[], locked = true): LedgerEvent[] {
  const id = { tournamentId: t };
  return [
    ev("TournamentCreated", { ...id, seasonId: 0, director: "d" }),
    ...["a", "b", "c"].map((player, entryIdx) => ev("Registered", { ...id, entryIdx, player })),
    ev("TournamentStarted", id, at),
    ev("LateRegClosed", { ...id, confirmedCount: 3 }),
    ...outs.map((entryIdx, i) => ev("Eliminated", { ...id, entryIdx, player: "?", elimPos: i + 1, eliminatedBy: 0 })),
    ev("ResultsFinalized", { ...id, logRoot: "0x" }),
    ...(locked ? [ev("ResultsLocked", id)] : []),
  ];
}
const season = ev("SeasonCreated", { seasonId: 0, startsAt: 1, endsAt: 9 });

describe("club", () => {
  it("dates and numbers tournaments by their start", () => {
    const { tournaments } = buildClub([season, ...game(0, 500, [2, 1]), ...game(1, 300, [2, 1])]);
    expect(tournaments.map((t) => [t.startedAt, t.number])).toEqual([[500, 2], [300, 1]]);
  });

  it("derives places, and drops an undone bust", () => {
    const events = game(0, 1, [2, 1]);
    const i = events.findIndex((e) => e.name === "Eliminated");
    const undone = { tournamentId: 0, entryIdx: 1, player: "b", elimPos: 1 };
    events.splice(i, 0, ev("Eliminated", { ...undone, eliminatedBy: 2 }), ev("EliminationUndone", undone));
    const [t] = buildClub([season, ...events]).tournaments;
    expect(results(t).map((r) => [r.entry.player, r.place, r.knockouts])).toEqual([["a", 1, 2], ["b", 2, 0], ["c", 3, 0]]);
  });

  it("ranks on locked results only, sharing ties", () => {
    const { tournaments } = buildClub([
      season,
      ...game(0, 1, [2, 1]),
      ...game(1, 2, [1, 2]),
      ...game(2, 3, [1, 2], false),
    ]);
    const rows = ranking(tournaments);
    expect(rows.map((r) => [r.player, r.rank, r.played])).toEqual([["a", 1, 2], ["b", 2, 2], ["c", 2, 2]]);
    expect(rows[0]).toMatchObject({ wins: 2, knockouts: 4, best: 1 });
  });

  it("shows who moved in the latest tournament", () => {
    // b was 2nd then 3rd, c the reverse: equal at the end, so c gained a rank.
    const { tournaments } = buildClub([season, ...game(0, 1, [2, 1]), ...game(1, 2, [1, 2])]);
    expect(ranking(tournaments).map((r) => [r.player, r.trend])).toEqual([["a", 0], ["b", 0], ["c", 1]]);
  });

  it("notices a corrected history", () => {
    const known = [season, ...game(0, 1, [2, 1])];
    expect(restarts(known, game(1, 2, [2, 1]))).toBe(false);
    expect(restarts(known, [ev("SeasonCreated", { seasonId: 0 })])).toBe(true);
  });
});

describe("pending busts", () => {
  const k = (entryIdx: number) => ({ entryIdx, by: 0 });
  it("forgets what was recorded although the reply was lost", () => {
    expect(reconcile([k(5), k(4)], { base: 1, busts: [k(4), k(3)] })).toEqual({ base: 2, busts: [k(3)], conflict: false });
  });
  it("reports a clash with another device, or an undo elsewhere", () => {
    expect(reconcile([k(5), k(9)], { base: 1, busts: [k(4)] }).conflict).toBe(true);
    expect(reconcile([], { base: 1, busts: [k(4)] }).conflict).toBe(true);
  });
});

describe("clock", () => {
  const min = 60_000;
  const levels = [
    { small: 1, big: 2, ante: 0, minutes: 10, rest: 5 },
    { small: 2, big: 4, ante: 0, minutes: 10, rest: 0 },
  ];
  it("runs through levels and breaks without drifting, even after a long sleep", () => {
    const c = toggle(newClock(levels), 1000);
    expect(remaining(c, 1000 + 4 * min)).toBe(6 * min);
    expect(settle(c, 1000 + 12 * min)).toMatchObject({ index: 0, resting: true, endsAt: 1000 + 15 * min });
    expect(settle(c, 1000 + 16 * min)).toMatchObject({ index: 1, resting: false, endsAt: 1000 + 25 * min });
    expect(settle(c, 1000 + 99 * min)).toMatchObject({ index: 1, endsAt: null, left: 0 });
  });
  it("keeps the time left across a pause", () => {
    const paused = toggle(toggle(newClock(levels), 0), 3 * min);
    expect(paused).toMatchObject({ endsAt: null, left: 7 * min });
    expect(toggle(paused, 60 * min).endsAt).toBe(67 * min);
  });
  it("jumps between levels, and knows the next break", () => {
    const c = newClock(levels);
    expect(untilBreak(c, 0)).toBe(10 * min);
    const second = jump(jump(c, following(c), 0), { index: 1, resting: false }, 0);
    expect([second.left, untilBreak(second, 0), following(second)]).toEqual([10 * min, null, null]);
    expect(preceding(c)).toBeNull();
  });
  it("refuses broken levels", () => {
    const c = jump(newClock(levels), { index: 1, resting: false }, 0);
    expect(validClock(newClock(DEFAULT_LEVELS))).toBe(true);
    expect(validClock({ ...c, index: 7 })).toBe(false);
    expect(validClock({ ...c, levels: [{ ...levels[0], minutes: 0 }] })).toBe(false);
    expect(format(59_001)).toBe("01:00");
  });
});

describe("seating", () => {
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  const sizes = (p: Seat[]) => [...Map.groupBy(p, (s) => s.table).values()].map((l) => l.length).sort((a, b) => b - a);

  it("stays balanced through random games, moving nobody without need", () => {
    for (let game = 0; game < 200; game++) {
      const size = () => 2 + Math.floor(Math.random() * 9);
      const at = { perTable: size(), final: size() };
      let present = range(2 + Math.floor(Math.random() * 40));
      let next = present.length;
      let plan = arrange([], present, at);
      while (present.length > 1) {
        if (Math.random() < 0.15) present = [...present, next++];
        else {
          const out = present[Math.floor(Math.random() * present.length)];
          present = present.filter((e) => e !== out);
        }
        const before = plan;
        plan = arrange(plan, present, at);
        const s = sizes(plan);
        expect(samePlayers(plan, present)).toBe(true);
        expect(s.length).toBe(present.length <= at.final ? 1 : Math.max(2, Math.ceil(present.length / at.perTable)));
        expect(s[0] - s.at(-1)!).toBeLessThanOrEqual(1);
        expect(new Set(plan.map((x) => `${x.table}/${x.seat}`)).size).toBe(plan.length);
        expect(Math.max(...plan.map((x) => x.seat))).toBeLessThanOrEqual(Math.max(at.perTable, at.final));
        // Same number of tables: one move at most.
        if (sizes(before).length === s.length) expect(moved(before, plan).length).toBeLessThanOrEqual(1);
        expect(arrange(plan, present, at)).toEqual(plan);
      }
    }
  });
  it("waits for the chosen number before forming the final table", () => {
    const at = { perTable: 9, final: 6 };
    const plan = arrange([], range(7), at);
    expect(sizes(plan)).toEqual([4, 3]);
    expect(sizes(arrange(plan, range(6), at))).toEqual([6]);
  });
  it("merges into a final table of nine", () => {
    const nine = { perTable: 9, final: 9 };
    const plan = arrange([], range(10), nine);
    expect(sizes(plan)).toEqual([5, 5]);
    const final = arrange(plan, range(9), nine);
    expect([sizes(final), reachedFinal(plan, final), moved(plan, final).length]).toEqual([[9], true, 4]);
  });
});
