import type { Interface } from "ethers";

/** TournamentPaymaster.Audience */
export const [CLOSED, NEWCOMER, PLAYER, OPERATOR] = [0, 1, 2, 3];

const selectors = (iface: Interface, sigs: string[]) => sigs.map((s) => iface.getFunction(s)!.selector);

/** The TournamentManager calls the paymaster covers. Keep in step with ledger/contract. */
export const playerSelectors = (manager: Interface) => selectors(manager, ["register(uint32)", "withdraw(uint32)"]);
/** Sponsored for operators only: see setOperator. */
export const directorSelectors = (manager: Interface) =>
  selectors(manager, [
    "startTournament(uint32)",
    "closeLateReg(uint32)",
    "markNoShow(uint32,uint16[])",
    "eliminate(uint32,(uint16,uint16)[])",
    "undoElimination(uint32,uint16,bytes32)",
    "finish(uint32,bytes32)",
    "cancelTournament(uint32,string)",
  ]);
