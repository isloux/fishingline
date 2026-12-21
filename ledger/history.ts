import { AbiCoder } from "ethers";
import { foldOrder } from "./hash";
import { LedgerError, type Hex32, type Knockout, type LedgerEvent } from "./types";

/**
 * A history as the actions that made it, without anything derived from them: no positions,
 * counts or hashes. This is what gets corrected. Replaying it rebuilds the rest, under the
 * same rules as live play.
 */
export type Step = { at: number } & (
  | { action: "CreateSeason"; startsAt: number; endsAt: number }
  | { action: "CloseSeason"; seasonId: number }
  | { action: "CreateTournament"; seasonId: number; director: string }
  | { action: "SetDirector"; tournamentId: number; director: string }
  | { action: "Start" | "CloseLateReg" | "Lock"; tournamentId: number }
  | { action: "Cancel"; tournamentId: number; reason: string }
  | { action: "Register" | "Withdraw"; tournamentId: number; player: Hex32 }
  | { action: "NoShow" | "Undo"; tournamentId: number; entryIdx: number }
  | { action: "Eliminate"; tournamentId: number; entryIdx: number; by: number }
  | { action: "Finish"; tournamentId: number; logRoot: Hex32 }
);

/** The action behind an event, or null for the player registry's events. */
export function stepOf({ at, name, args }: LedgerEvent): Step | null {
  const n = (k: string) => Number(args[k]);
  const s = (k: string) => String(args[k]);
  const tournamentId = n("tournamentId");
  switch (name) {
    case "SeasonCreated":
      return { at, action: "CreateSeason", startsAt: n("startsAt"), endsAt: n("endsAt") };
    case "SeasonClosed":
      return { at, action: "CloseSeason", seasonId: n("seasonId") };
    case "TournamentCreated":
      return { at, action: "CreateTournament", seasonId: n("seasonId"), director: s("director") };
    case "DirectorChanged":
      return { at, action: "SetDirector", tournamentId, director: s("director") };
    case "TournamentStarted":
      return { at, action: "Start", tournamentId };
    case "LateRegClosed":
      return { at, action: "CloseLateReg", tournamentId };
    case "TournamentCancelled":
      return { at, action: "Cancel", tournamentId, reason: s("reason") };
    case "Registered":
      return { at, action: "Register", tournamentId, player: s("player") };
    case "Withdrawn":
      return { at, action: "Withdraw", tournamentId, player: s("player") };
    case "NoShowRemoved":
      return { at, action: "NoShow", tournamentId, entryIdx: n("entryIdx") };
    case "Eliminated":
      return { at, action: "Eliminate", tournamentId, entryIdx: n("entryIdx"), by: n("eliminatedBy") };
    case "EliminationUndone":
      return { at, action: "Undo", tournamentId, entryIdx: n("entryIdx") };
    case "ResultsFinalized":
      return { at, action: "Finish", tournamentId, logRoot: s("logRoot") };
    case "ResultsLocked":
      return { at, action: "Lock", tournamentId };
    default:
      return null;
  }
}

export const toSteps = (events: LedgerEvent[]): Step[] =>
  events.map(stepOf).filter((s): s is Step => s !== null);

/** TournamentManager.Action, in the order the contract declares it. */
const ACTIONS: Step["action"][] = [
  "CreateSeason",
  "CloseSeason",
  "CreateTournament",
  "SetDirector",
  "Start",
  "CloseLateReg",
  "Cancel",
  "Register",
  "Withdraw",
  "NoShow",
  "Eliminate",
  "Undo",
  "Finish",
  "Lock",
];

export interface EncodedStep {
  at: number;
  action: number;
  id: number;
  data: string;
}

/** The whole history as TournamentManager.replay() takes it. */
export function encodeSteps(steps: Step[]): EncodedStep[] {
  const abi = AbiCoder.defaultAbiCoder();
  const orders = new Map<number, Knockout[]>();
  return steps.map((s, i) => {
    const action = ACTIONS.indexOf(s.action);
    if (action < 0) throw new LedgerError("InvalidArgument", `step ${i}: unknown action ${s.action}`);
    let data = "0x";
    switch (s.action) {
      case "CreateSeason":
        data = abi.encode(["uint64", "uint64"], [s.startsAt, s.endsAt]);
        break;
      case "CreateTournament":
      case "SetDirector":
        data = abi.encode(["address"], [s.director]);
        break;
      case "Cancel":
        data = abi.encode(["string"], [s.reason]);
        break;
      case "Register":
      case "Withdraw":
        data = abi.encode(["bytes32"], [s.player]);
        break;
      case "NoShow":
        data = abi.encode(["uint16[]"], [[s.entryIdx]]);
        break;
      case "Eliminate": {
        const order = orders.get(s.tournamentId) ?? [];
        orders.set(s.tournamentId, [...order, { entryIdx: s.entryIdx, by: s.by }]);
        data = abi.encode(["tuple(uint16,uint16)[]"], [[[s.entryIdx, s.by]]]);
        break;
      }
      case "Undo": {
        // The contract wants the running hash as it was before the bust taken back.
        const order = (orders.get(s.tournamentId) ?? []).slice(0, -1);
        orders.set(s.tournamentId, order);
        data = abi.encode(["uint16", "bytes32"], [s.entryIdx, foldOrder(order)]);
        break;
      }
      case "Finish":
        data = abi.encode(["bytes32"], [s.logRoot]);
        break;
    }
    const id = "tournamentId" in s ? s.tournamentId : "seasonId" in s ? s.seasonId : 0;
    return { at: s.at, action, id, data };
  });
}
