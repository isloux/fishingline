import type { Knockout } from "$ledger/types";

/** Busts entered on this device and not yet known to be recorded. */
export interface Pending {
  /** How many busts were recorded when the first of these was entered. */
  base: number;
  busts: Knockout[];
}

const same = (a: Knockout, b: Knockout) => a.entryIdx === b.entryIdx && a.by === b.by;

/**
 * Drops what turns out to be recorded already, which happens when the reply was lost.
 * `conflict` means something else was recorded meanwhile, so a person has to decide.
 */
export function reconcile(recorded: Knockout[], p: Pending): Pending & { conflict: boolean } {
  let { base } = p;
  const busts = [...p.busts];
  if (!busts.length) return { base: recorded.length, busts, conflict: false };
  while (busts.length && base < recorded.length && same(recorded[base], busts[0])) {
    busts.shift();
    base++;
  }
  return { base, busts, conflict: busts.length > 0 && base !== recorded.length };
}

export function load(key: string): Pending {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? "");
    if (Number.isInteger(p.base) && Array.isArray(p.busts)) return p;
  } catch {
    // nothing saved
  }
  return { base: 0, busts: [] };
}

export function save(key: string, p: Pending): void {
  if (p.busts.length) localStorage.setItem(key, JSON.stringify({ base: p.base, busts: p.busts }));
  else localStorage.removeItem(key);
}
