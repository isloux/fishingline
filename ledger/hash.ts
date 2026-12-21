import { AbiCoder, keccak256, toUtf8Bytes } from "ethers";
import { ZERO_HASH, type Hex32, type Knockout } from "./types";
import { encodeName } from "./username";

/**
 * The contracts' encodings, byte for byte. Changing anything here breaks verification
 * against results that are already recorded.
 */
const coder = AbiCoder.defaultAbiCoder();

/** PlayerRegistry.NAMESPACE */
const NAMESPACE = keccak256(toUtf8Bytes("poker.player.v1"));

/** PlayerRegistry.userIdFor: case-insensitive for ASCII letters. */
export function userIdFor(username: string): Hex32 {
  const lower = username.replace(/[A-Z]/g, (c) => c.toLowerCase());
  return keccak256(coder.encode(["bytes32", "bytes32"], [NAMESPACE, encodeName(lower)]));
}

/** The fold in TournamentManager.eliminate, optionally continuing from an earlier head. */
export function foldOrder(busts: readonly Knockout[], from: Hex32 = ZERO_HASH): Hex32 {
  return busts.reduce(
    (h, b) => keccak256(coder.encode(["bytes32", "uint16", "uint16"], [h, b.entryIdx, b.by])),
    from
  );
}

/** TournamentManager.computeResultsHash */
export function resultsHash(t: number, confirmedCount: number, orderHash: Hex32): Hex32 {
  return keccak256(coder.encode(["uint32", "uint32", "bytes32"], [t, confirmedCount, orderHash]));
}
