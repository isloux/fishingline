/** Who sits where. Drawn on the director's device and kept only there. */
export interface Seat {
  entryIdx: number;
  table: number;
  seat: number;
}

/** Players per table before the final one, and at the final one. */
export interface Sizes {
  perTable: number;
  final: number;
}
export const DEFAULT_SIZE = 9;
export const MAX_SIZE = 10;

/** One table only once the final table can be formed; until then at least two. */
export const tablesFor = (players: number, { perTable, final }: Sizes) =>
  players <= final ? 1 : Math.max(2, Math.ceil(players / perTable));

export function shuffled<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * The plan once `present` are the players still in: newcomers get a seat, leavers free
 * theirs, and as few others as possible move. Changes nothing when nothing has to change.
 */
export function arrange(plan: Seat[], present: number[], sizes: Sizes): Seat[] {
  const here = new Set(present);
  const tables = new Map<number, Seat[]>();
  for (const s of plan) {
    if (!tables.has(s.table)) tables.set(s.table, []);
    if (here.has(s.entryIdx)) tables.get(s.table)!.push(s);
  }
  const all = () => [...tables].map(([number, seats]) => ({ number, seats }));
  const emptiest = () => all().sort((a, b) => a.seats.length - b.seats.length || a.number - b.number)[0];
  const sit = (entryIdx: number) => {
    const { number: table, seats } = emptiest();
    let seat = 1;
    while (seats.some((s) => s.seat === seat)) seat++;
    seats.push({ entryIdx, table, seat });
  };

  // As few tables as their size allows. The emptiest ones are broken up.
  const wanted = tablesFor(here.size, sizes);
  const fullest = all().sort((a, b) => b.seats.length - a.seats.length || a.number - b.number);
  const homeless = fullest.slice(wanted).flatMap((x) => (tables.delete(x.number), x.seats.map((s) => s.entryIdx)));
  for (let number = 1; tables.size < wanted; number++) if (!tables.has(number)) tables.set(number, []);
  const seated = new Set(plan.map((s) => s.entryIdx));
  for (const entryIdx of shuffled([...homeless, ...present.filter((e) => !seated.has(e))])) sit(entryIdx);

  // Then no two tables more than one player apart: someone drawn at a fullest table moves.
  for (;;) {
    const most = Math.max(...all().map((x) => x.seats.length));
    if (most - emptiest().seats.length <= 1) break;
    const from = shuffled(all().filter((x) => x.seats.length === most))[0];
    const { entryIdx } = shuffled(from.seats)[0];
    tables.set(from.number, from.seats.filter((s) => s.entryIdx !== entryIdx));
    sit(entryIdx);
  }
  return all().flatMap((x) => x.seats).sort((a, b) => a.table - b.table || a.seat - b.seat);
}

export const samePlayers = (plan: Seat[], present: number[]) =>
  plan.length === present.length && plan.every((s) => present.includes(s.entryIdx));

/** Who has to get up and go to another table. */
export function moved(before: Seat[], after: Seat[]): Seat[] {
  const was = new Map(before.map((s) => [s.entryIdx, s.table]));
  return after.filter((s) => was.has(s.entryIdx) && was.get(s.entryIdx) !== s.table);
}
const tableCount = (seats: Seat[]) => new Set(seats.map((s) => s.table)).size;
/** Several tables have just become one. */
export const reachedFinal = (before: Seat[], after: Seat[]) => tableCount(before) > 1 && tableCount(after) === 1;

export const validPlan = (v: unknown): v is Seat[] =>
  Array.isArray(v) && v.every((s) => s && [s.entryIdx, s.table, s.seat].every((n) => Number.isInteger(n) && n >= 0));
