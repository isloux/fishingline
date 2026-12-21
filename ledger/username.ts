import { decodeBytes32String, encodeBytes32String } from "ethers";
import { LedgerError } from "./types";

/**
 * Printable ASCII only, so no two names can look alike through hidden or lookalike
 * characters. The SQLite server enforces this. On zkSync only our client does: the
 * contract itself still accepts any bytes (OPEN_ISSUES.md, issue 2).
 */
const USERNAME = /^[A-Za-z0-9_.-]{3,31}$/;

export function checkUsername(v: unknown): string {
  if (typeof v !== "string" || !USERNAME.test(v)) {
    throw new LedgerError(
      "InvalidUsername",
      "a username is 3 to 31 characters: letters, digits, underscore, hyphen or dot"
    );
  }
  return v;
}

export const encodeName = (name: string): string => encodeBytes32String(name);

/** Never throws: a name claimed outside our client may not be valid text. */
export function decodeName(raw: string): string {
  try {
    const name = decodeBytes32String(raw);
    // Printable ASCII, the space aside: anything else could disguise itself as another name.
    return /^[\x21-\x7e]+$/.test(name) ? name : raw;
  } catch {
    return raw;
  }
}
