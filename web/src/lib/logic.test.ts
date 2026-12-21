import { describe, expect, it } from "vitest";
import type { LedgerEvent } from "$ledger/types";
import { buildClub, ranking, restarts, results } from "./club";
import { reconcile } from "./pending";
import { coefficient, pointsFor } from "./points";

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
