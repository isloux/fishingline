/**
 * The club's points, as in PokerApp. Nothing here is recorded anywhere: every ranking is
 * recalculated from the results, so a change to this file changes past seasons too.
 */
export interface Points {
  place: number;
  itm: number;
  finalTable: number;
  knockouts: number;
  total: number;
}

const FINAL_TABLE = 9;
const IN_THE_MONEY = 4;
const BONUS = 5;

export function coefficient(place: number): number {
  if (place === 1) return 2;
  if (place === 2) return 1.5;
  return Math.max(0.1, (15 - place) / 10);
}

export function pointsFor(place: number, players: number, knockouts: number): Points {
  const p = {
    place: Math.round((players - place + 1) * coefficient(place) * 10),
    itm: place <= IN_THE_MONEY ? BONUS : 0,
    finalTable: place <= FINAL_TABLE ? BONUS : 0,
    knockouts: knockouts * BONUS,
  };
  return { ...p, total: p.place + p.itm + p.finalTable + p.knockouts };
}
