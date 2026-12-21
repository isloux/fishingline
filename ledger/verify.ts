import { foldOrder, resultsHash } from "./hash";
import { EntryStatus, Hex32, Knockout, Ledger, LedgerError, TournamentStatus } from "./types";

export interface Standing {
  entryIdx: number;
  player: Hex32;
  /** 0 while undecided, and for withdrawn and no-show entries. */
  place: number;
  eliminatedBy: number;
}

export interface Verification {
  ok: boolean;
  /** Empty when ok. */
  problems: string[];
  standings: Standing[];
  /** Corrections published after the lock. They do not alter the standings above. */
  amendments: { at: number; resultsHash: Hex32; reason: string }[];
}

/**
 * Rebuilds a tournament from its events alone and compares it with what the backend
 * reports. On zkSync this proves the standings match the chain. In SQLite mode it catches
 * corruption and stray edits, but not an operator who rewrites the state and events together.
 */
export async function verifyTournament(ledger: Ledger, t: number): Promise<Verification> {
  const [tn, entries, events] = await Promise.all([
    ledger.tournament(t),
    ledger.allEntries(t),
    ledger.events({ tournamentId: t }),
  ]);
  if (!tn) throw new LedgerError("UnknownTournament");

  const problems: string[] = [];
  const expect = (ok: boolean, problem: string) => {
    if (!ok) problems.push(problem);
  };

  // Replay.
  const seen = new Map<number, { player: string; status: EntryStatus; pos: number; by: number }>();
  const order: Knockout[] = [];
  let lockedHash: string | undefined;
  const amendments: Verification["amendments"] = [];
  for (const { name, args, at } of events) {
    const idx = Number(args.entryIdx);
    const entry = seen.get(idx);
    switch (name) {
      case "Registered":
        // A player who withdrew or was a no-show comes back to the same entry.
        if (entry) {
          const gone = entry.status === EntryStatus.Withdrawn || entry.status === EntryStatus.NoShow;
          expect(gone && entry.player === args.player, `entry ${idx} was registered twice`);
        } else {
          expect(idx === seen.size, `entry ${idx} was registered out of sequence`);
        }
        seen.set(idx, { player: String(args.player), status: EntryStatus.Registered, pos: 0, by: 65535 });
        break;
      case "Withdrawn":
      case "NoShowRemoved":
      case "Eliminated":
        if (!entry || entry.status !== EntryStatus.Registered || entry.player !== args.player) {
          problems.push(`${name} does not fit entry ${idx}`);
          break;
        }
        if (name === "Eliminated") {
          order.push({ entryIdx: idx, by: Number(args.eliminatedBy) });
          expect(Number(args.elimPos) === order.length, `entry ${idx} has the wrong elimination position`);
          Object.assign(entry, { status: EntryStatus.Eliminated, pos: order.length, by: Number(args.eliminatedBy) });
        } else {
          entry.status = name === "Withdrawn" ? EntryStatus.Withdrawn : EntryStatus.NoShow;
        }
        break;
      case "EliminationUndone": {
        const last = order.pop();
        if (!entry || last?.entryIdx !== idx) {
          problems.push(`an elimination was undone out of turn (entry ${idx})`);
          break;
        }
        Object.assign(entry, { status: EntryStatus.Registered, pos: 0, by: 65535 });
        break;
      }
      case "ResultsLocked":
        lockedHash = String(args.resultsHash);
        break;
      case "ResultsAmended":
        amendments.push({ at, resultsHash: String(args.newResultsHash), reason: String(args.reason) });
        break;
    }
  }

  // Compare.
  const field = [...seen.values()].filter(
    (e) => e.status === EntryStatus.Registered || e.status === EntryStatus.Eliminated
  ).length;
  expect(tn.confirmedCount === field, "the field size does not match the events");
  expect(tn.eliminatedCount === order.length, "the number of eliminations does not match the events");
  expect(tn.orderHash === foldOrder(order), "the order hash does not match the events");
  expect(entries.length === seen.size, "the number of entries does not match the events");
  for (const e of entries) {
    const s = seen.get(e.entryIdx);
    expect(
      !!s && s.player === e.player && s.status === e.status && s.pos === e.elimPos && s.by === e.eliminatedBy,
      `entry ${e.entryIdx} does not match the events`
    );
  }
  if (tn.status === TournamentStatus.Locked) {
    const rebuilt = resultsHash(t, field, foldOrder(order));
    expect(tn.resultsHash === rebuilt, "the locked results hash does not match the events");
    expect(lockedHash === rebuilt, "the hash published at lock does not match the events");
  }

  // place = field size - eliminations before this one; the one never eliminated wins.
  const decided = tn.status === TournamentStatus.Finished || tn.status === TournamentStatus.Locked;
  const standings = [...seen].map(([entryIdx, s]) => ({
    entryIdx,
    player: s.player,
    place: s.pos ? field - (s.pos - 1) : decided && s.status === EntryStatus.Registered ? 1 : 0,
    eliminatedBy: s.by,
  }));
  return { ok: problems.length === 0, problems, standings, amendments };
}
