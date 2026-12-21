import type { Entry } from "./types";

/** The entries that are out, in the order they went. */
export const eliminationOrder = (entries: Entry[]): Entry[] =>
  entries.filter((e) => e.elimPos > 0).sort((a, b) => a.elimPos - b.elimPos);
