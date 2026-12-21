/** The tournament clock. It lives on the director's device and is never recorded. */
export interface Level {
  small: number;
  big: number;
  ante: number;
  minutes: number;
  /** Minutes of break after this level; 0 for none. */
  rest: number;
}
export interface Clock {
  levels: Level[];
  index: number;
  /** In the break that follows level `index`. */
  resting: boolean;
  /** When the level or break ends; null while paused. */
  endsAt: number | null;
  /** Milliseconds left, while paused. */
  left: number;
}

const level = (small: number, big: number, minutes = 20, rest = 0): Level => ({ small, big, ante: 0, minutes, rest });
/** PokerApp's default structure. */
export const DEFAULT_LEVELS: Level[] = [
  level(100, 100), level(100, 200), level(100, 300), level(200, 400), level(300, 600, 20, 10),
  level(400, 800), level(500, 1000), level(600, 1200), level(800, 1600), level(1000, 2000, 15),
  level(1200, 2400, 15, 10), level(1500, 3000, 15), level(2000, 4000, 15), level(2500, 5000, 10), level(5000, 10000, 10),
];
export const MAX_LEVELS = 60;

type Phase = Pick<Clock, "index" | "resting">;
const duration = (c: Clock, p: Phase = c) => (p.resting ? c.levels[p.index].rest : c.levels[p.index].minutes) * 60_000;

export const newClock = (levels: Level[]): Clock => ({
  levels, index: 0, resting: false, endsAt: null, left: levels[0].minutes * 60_000,
});

export function following(c: Clock): Phase | null {
  if (!c.resting && c.levels[c.index].rest > 0) return { index: c.index, resting: true };
  return c.index + 1 < c.levels.length ? { index: c.index + 1, resting: false } : null;
}
export function preceding(c: Clock): Phase | null {
  if (c.resting) return { index: c.index, resting: false };
  return c.index > 0 ? { index: c.index - 1, resting: false } : null;
}

/** The clock as it stands now: levels that ran out are passed, each from the exact end of the last. */
export function settle(c: Clock, now: number): Clock {
  while (c.endsAt !== null && c.endsAt <= now) {
    const next = following(c);
    c = next ? { ...c, ...next, endsAt: c.endsAt + duration(c, next) } : { ...c, endsAt: null, left: 0 };
  }
  return c;
}
export const remaining = (c: Clock, now: number) => (c.endsAt === null ? c.left : Math.max(0, c.endsAt - now));

export function toggle(c: Clock, now: number): Clock {
  c = settle(c, now);
  return c.endsAt === null ? { ...c, endsAt: now + c.left } : { ...c, endsAt: null, left: c.endsAt - now };
}
export function jump(c: Clock, to: Phase | null, now: number): Clock {
  if (!to) return c;
  const left = duration(c, to);
  return { ...c, ...to, left, endsAt: c.endsAt === null ? null : now + left };
}
/** Time until the next break, or null when none is left. */
export function untilBreak(c: Clock, now: number): number | null {
  if (c.resting) return null;
  let ms = remaining(c, now);
  for (let i = c.index; i < c.levels.length; i++) {
    if (i > c.index) ms += c.levels[i].minutes * 60_000;
    if (c.levels[i].rest > 0) return ms;
  }
  return null;
}
export function format(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const whole = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
export function validLevels(v: unknown): v is Level[] {
  return Array.isArray(v) && v.length > 0 && v.length <= MAX_LEVELS && v.every((l) =>
    l && whole(l.small, 0, 1e9) && whole(l.big, 1, 1e9) && whole(l.ante, 0, 1e9) && whole(l.minutes, 1, 600) && whole(l.rest, 0, 600));
}
export const validClock = (c: any): c is Clock =>
  !!c && validLevels(c.levels) && whole(c.index, 0, c.levels.length - 1) && typeof c.resting === "boolean" &&
  (!c.resting || c.levels[c.index].rest > 0) &&
  (c.endsAt === null || Number.isFinite(c.endsAt)) && Number.isFinite(c.left) && c.left >= 0;
