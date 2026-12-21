import argon2 from "argon2";
import { createHash, randomBytes } from "crypto";
import { userIdFor } from "../ledger/hash";
import { Hex32, LedgerError } from "../ledger/types";
import { checkUsername } from "../ledger/username";
import type { Db } from "./db";
import { SqliteLedger } from "./sqliteLedger";

export const SESSION_DAYS = 30;

/** After this many failures for one name from one address, further tries wait. */
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function checkPassword(v: unknown): string {
  if (typeof v !== "string" || v.length < 10 || v.length > 200) {
    throw new LedgerError("InvalidPassword", "a password is 10 to 200 characters");
  }
  return v;
}

export const hashPassword = (password: string) => argon2.hash(checkPassword(password));

export class Auth {
  private readonly failures = new Map<string, { count: number; until: number }>();
  /** Checked when the name is unknown, so timing does not reveal which names exist. */
  private readonly decoy = argon2.hash(randomBytes(16).toString("hex"));

  constructor(
    private readonly db: Db,
    private readonly ledger: SqliteLedger,
    private readonly clock: () => number = Date.now
  ) {}

  async signUp(username: unknown, password: unknown): Promise<{ userId: Hex32; token: string }> {
    const name = checkUsername(username);
    const hash = await hashPassword(checkPassword(password));
    const userId = this.ledger.createPlayer(name, hash);
    return { userId, token: this.openSession(userId) };
  }

  async signIn(username: unknown, password: unknown, ip: string): Promise<{ userId: Hex32; token: string }> {
    const refused = new LedgerError("InvalidCredentials", "wrong username or password");
    if (typeof username !== "string" || typeof password !== "string") throw refused;

    // Keyed by address too, so a stranger cannot lock a director out mid-tournament.
    const key = `${ip} ${username.toLowerCase().slice(0, 40)}`;
    this.countAttempt(key);

    let userId: Hex32 | undefined;
    try {
      userId = userIdFor(checkUsername(username));
    } catch {
      // not a possible name: fails below, like any unknown one
    }
    const stored = userId && this.passwordHash(userId);
    const ok = await argon2.verify(stored ?? (await this.decoy), password.slice(0, 200));
    // Read again: the password may have been reset while this one was being checked.
    if (!ok || !stored || !userId || this.passwordHash(userId) !== stored) throw refused;

    this.failures.delete(key);
    return { userId, token: this.openSession(userId) };
  }

  /** Counted before the slow check, so parallel guesses cannot slip past the limit. */
  private countAttempt(key: string) {
    const now = this.clock();
    if (this.failures.size > 10_000) {
      for (const [k, f] of this.failures) if (f.until <= now) this.failures.delete(k);
    }
    const f = this.failures.get(key);
    if (!f || f.until <= now) {
      this.failures.set(key, { count: 1, until: now + FAILURE_WINDOW_MS });
    } else if (++f.count > MAX_FAILURES) {
      throw new LedgerError("RateLimited", "too many attempts; try again in a few minutes");
    }
  }

  async changePassword(userId: Hex32, current: unknown, next: unknown): Promise<string> {
    const stored = this.passwordHash(userId);
    if (!stored || typeof current !== "string" || !(await argon2.verify(stored, current.slice(0, 200)))) {
      throw new LedgerError("InvalidCredentials", "wrong password");
    }
    const hash = await hashPassword(checkPassword(next));
    return this.db
      .transaction(() => {
        const { changes } = this.db
          .prepare("UPDATE players SET password_hash = ? WHERE user_id = ? AND password_hash = ?")
          .run(hash, userId, stored);
        if (!changes) throw new LedgerError("InvalidCredentials", "the password has just been changed");
        this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
        return this.openSession(userId);
      })
      .immediate();
  }

  /** Only a hash of the token is kept, so a leaked database opens no session. */
  private openSession(userId: Hex32): string {
    const token = randomBytes(32).toString("base64url");
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(this.clock());
    this.db
      .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(sha256(token), userId, this.clock() + SESSION_DAYS * 86_400_000);
    return token;
  }

  /** The user a session token belongs to, or null. */
  userOf(token: string | undefined): Hex32 | null {
    if (!token) return null;
    const row = this.db
      .prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?")
      .get(sha256(token), this.clock()) as { user_id: string } | undefined;
    return row?.user_id ?? null;
  }

  signOut(token: string | undefined): void {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  private passwordHash(userId: Hex32): string | undefined {
    const row = this.db.prepare("SELECT password_hash FROM players WHERE user_id = ?").get(userId) as
      | { password_hash: string }
      | undefined;
    return row?.password_hash;
  }
}
