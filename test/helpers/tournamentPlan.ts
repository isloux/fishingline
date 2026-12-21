import { NO_ELIMINATOR } from "../../ledger/types";

/** Players a generated tournament may draw on; one slot is one player. */
export const MAX_SLOTS = 40;

/** Small deterministic PRNG, so a failing round can be replayed from its seed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), // inclusive
    pick: <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)],
  };
}
export type Rng = ReturnType<typeof rng>;

// ------------------------------------------------------------------ model

export type St = "reg" | "wd" | "ns" | "out";
export type ModelEntry = { slot: number; st: St; pos?: number; by?: number };
export type Op =
  | { k: "register"; slot: number }
  | { k: "withdraw"; slot: number }
  | { k: "start" }
  | { k: "noshow"; idx: number }
  | { k: "close" }
  | { k: "bust"; idx: number; by: number };

export type Plan = { ops: Op[]; entries: ModelEntry[]; order: { entryIdx: number; by: number }[] };

/** Builds a legal sequence of operations and the model's view of where it ends up. */
export function plan(r: Rng): Plan {
  const entries: ModelEntry[] = [];
  const ops: Op[] = [];
  const order: Plan["order"] = [];
  let nextSlot = 0;

  const survivors = () => entries.map((e, i) => (e.st === "reg" ? i : -1)).filter((i) => i >= 0);
  /** Someone credited with a knockout played, so cannot be a no-show. */
  const uncredited = () => survivors().filter((i) => !order.some((b) => b.by === i));
  const register = () => {
    ops.push({ k: "register", slot: nextSlot });
    entries.push({ slot: nextSlot++, st: "reg" });
  };
  const bust = () => {
    const idx = r.pick(survivors());
    // Eliminator: nobody credited, or any entry that played (still in, or already out).
    const eligible = entries.map((e, i) => (i !== idx && (e.st === "reg" || e.st === "out") ? i : -1)).filter((i) => i >= 0);
    const by = eligible.length === 0 || r.next() < 0.35 ? NO_ELIMINATOR : r.pick(eligible);
    ops.push({ k: "bust", idx, by });
    entries[idx].st = "out";
    entries[idx].pos = order.length + 1;
    entries[idx].by = by;
    order.push({ entryIdx: idx, by });
  };

  // Registering: a field, some of whom change their mind before the start.
  const initial = r.int(2, 10);
  for (let i = 0; i < initial; i++) register();
  for (let i = 0; i < entries.length; i++) {
    if (survivors().length > 2 && r.next() < 0.2) {
      ops.push({ k: "withdraw", slot: entries[i].slot });
      entries[i].st = "wd";
    }
  }
  ops.push({ k: "start" });

  // Running with late registration open: arrivals, no-shows and busts in any order.
  const steps = r.int(0, 14);
  for (let s = 0; s < steps; s++) {
    const roll = r.next();
    if (roll < 0.3 && nextSlot < MAX_SLOTS) {
      register();
    } else if (roll < 0.5 && survivors().length >= 2 && uncredited().length) {
      const idx = r.pick(uncredited());
      ops.push({ k: "noshow", idx });
      entries[idx].st = "ns";
    } else if (survivors().length >= 2) {
      bust();
    }
  }

  // The field is declared final, then play out to a single survivor.
  ops.push({ k: "close" });
  while (survivors().length > 1) bust();

  return { ops, entries, order };
}
