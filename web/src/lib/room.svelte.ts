import { app } from "./app.svelte";
import { DEFAULT_LEVELS, newClock, remaining, settle, validClock, validLevels, type Clock, type Level } from "./clock";
import { arrange, DEFAULT_SIZE, MAX_SIZE, samePlayers, validPlan, type Seat } from "./seating";

/** What the director's device keeps about the room. Nothing here reaches the ledger or a server. */
interface Saved {
  clock: Clock;
  perTable: number;
  final: number;
  stack: number;
  seats: Seat[];
  /** Earlier plans, latest last, so that undoing a bust gives everyone their seat back. */
  earlier: Seat[][];
}
const KEPT = 10;
const whole = (v: unknown, min: number, max: number, other: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : other;
function read(key: string): any {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/** One tournament's clock and tables. Other windows of the same browser follow along. */
export class Room {
  #key: string;
  #saved = $state.raw<Saved>()!;
  #now = $state(Date.now());
  clock = $derived(settle(this.#saved.clock, this.#now));
  left = $derived(remaining(this.clock, this.#now));
  // Derived, not getters: whoever reads one must not be woken by a change to another.
  perTable = $derived(this.#saved.perTable);
  final = $derived(this.#saved.final);
  stack = $derived(this.#saved.stack);
  seats = $derived(this.#saved.seats);
  get now() { return this.#now; }

  constructor(id: number) {
    this.#key = `room:${app.id}:${id}`;
    this.#load();
  }

  static exists = (id: number) => localStorage.getItem(`room:${app.id}:${id}`) !== null;

  #load() {
    const own = read(this.#key);
    const usual = read("room:usual"); // the last structure used, for the next tournament
    const levels = validLevels(usual?.levels) ? usual.levels : DEFAULT_LEVELS;
    this.#saved = {
      clock: validClock(own?.clock) ? own.clock : newClock(levels),
      perTable: whole(own?.perTable ?? usual?.perTable, 2, MAX_SIZE, DEFAULT_SIZE),
      final: whole(own?.final ?? usual?.final, 2, MAX_SIZE, DEFAULT_SIZE),
      stack: whole(own?.stack ?? usual?.stack, 1, 1e9, 15_000),
      seats: validPlan(own?.seats) ? own.seats : [],
      earlier: Array.isArray(own?.earlier) && own.earlier.every(validPlan) ? own.earlier : [],
    };
  }

  start(): () => void {
    const timer = setInterval(() => (this.#now = Date.now()), 250);
    const follow = (e: StorageEvent) => e.key === this.#key && this.#load();
    window.addEventListener("storage", follow);
    return () => {
      clearInterval(timer);
      window.removeEventListener("storage", follow);
    };
  }

  /** Written even when unchanged, so that the big screen knows this is the director's device. */
  save(change: Partial<Saved> = {}) {
    this.#saved = { ...this.#saved, ...change };
    localStorage.setItem(this.#key, JSON.stringify(this.#saved));
  }
  act(change: (c: Clock, now: number) => Clock) {
    this.#now = Date.now();
    this.save({ clock: change(settle(this.#saved.clock, this.#now), this.#now) });
  }
  /** Brings the plan up to date with who is still in. */
  seat(present: number[]) {
    this.#load(); // another window may just have done it
    const { seats, earlier } = this.#saved;
    if (samePlayers(seats, present)) {
      const same = arrange(seats, present, this.#saved);
      if (JSON.stringify(same) !== JSON.stringify(seats)) this.save({ seats: same, earlier: [] });
      return;
    }
    const i = earlier.findLastIndex((plan) => samePlayers(plan, present));
    if (i >= 0) this.save({ seats: earlier[i], earlier: earlier.slice(0, i) });
    else this.save({ seats: arrange(seats, present, this.#saved), earlier: [...earlier, seats].slice(-KEPT) });
  }
  remember(levels: Level[]) {
    localStorage.setItem("room:usual", JSON.stringify({ levels, perTable: this.perTable, final: this.final, stack: this.stack }));
  }
}
