# Open issues

From the code review of 2026-12-21. Line numbers are as of that date.

| # | Issue | Where | Priority |
|---|---|---|---|
| 1 | Anyone can drain the paymaster | `contracts/TournamentPaymaster.sol:94` | High |
| 2 | Usernames accept any bytes | `contracts/PlayerRegistry.sol:50` | High |
| 3 | Cooldown blocks new players from registering | `deploy/001_deploy_core.ts:31` | Medium |
| 4 | Directors without ETH cannot cancel | `deploy/001_deploy_core.ts:75` | Medium |
| 5 | `AMOUNT=0` withdraws the whole balance | `scripts/paymaster-admin.ts:77` | Medium |
| 6 | Register/withdraw loops can fill the entry list | `contracts/TournamentManager.sol:250` | Medium |
| 7 | A mistaken bust cannot be corrected | `contracts/TournamentManager.sol:324` | Medium |
| 8 | Season end dates are not enforced | `contracts/TournamentManager.sol:176` | Low |
| 9 | A credited eliminator can become a no-show | `contracts/TournamentManager.sol:291` | Low |
| 10 | Two type errors in the tests | `test/` | Low |

## High

### 1. Anyone can drain the paymaster

The cooldown is per address, and new addresses are free. An attacker can send one sponsored
call from each of thousands of wallets, at up to 3,000,000 gas each. Calls that revert during
execution still cost the paymaster. Once it is empty, players without ETH cannot transact.

**Suggested fix:** add a global spending cap per day. Consider sponsoring only approved
players, or requiring a registered player for `register` and `withdraw`. Until then, keep the
balance small and use `ACTION=pause` between events.

### 2. Usernames accept any bytes

`claimUsername()` rejects only an all-zero name.

- Hidden characters allow lookalikes: `zoe` followed by a NUL and `0x01` is a different player
  from `zoe`, but can look the same on screen.
- The documented 31-byte limit is not enforced. A full 32-byte name makes ethers'
  `decodeBytes32String` throw, which could break any page that lists the player.

**Suggested fix:** allow only a strict set of printable characters, with nothing but zeros
after the name, and require the last byte to be zero. Names already claimed are unaffected, so
clients should also decode names defensively.

## Medium

### 3. Cooldown blocks new players from registering

The default 60-second cooldown covers all sponsored calls from a sender, so claiming a
username blocks the `register()` that normally follows. The live-node tests mostly run with a
cooldown of 0, so their happy path does not show this.

**Suggested fix:** track the cooldown per function, or allow a small burst. Setting a shorter
`COOLDOWN` at deployment is a stopgap.

### 4. Directors without ETH cannot cancel

Directors may call `cancelTournament(uint32,string)`, but it is missing from the paymaster
allowlist, so a sponsored call is declined with `CallNotAllowed`.

**Suggested fix:** add it to `managerSelectors`. For a paymaster that is already deployed, the
owner can call `setAllowed`.

### 5. `AMOUNT=0` withdraws the whole balance

The script passes 0 to the contract, which treats it as "everything". Leaving `AMOUNT` out does
the same.

**Suggested fix:** reject zero, and require an explicit `AMOUNT=all` for a full withdrawal.

### 6. Register/withdraw loops can fill the entry list

Each `register()` adds an entry and `withdraw()` leaves the old one in place. Before the start,
one player paying their own gas can loop the two. The list may become too large for
`allEntries()` to return, and at 65,535 entries nobody else can register (`FieldFull`).

**Suggested fix:** reuse the player's withdrawn entry when they register again, or cap the
number of registrations per player.

### 7. A mistaken bust cannot be corrected

Once a bust is recorded, the only options are to cancel the tournament, or to lock the wrong
result and publish an amendment. After `finish()`, cancelling is not possible either.

**Decision needed:** this may be an acceptable trade-off for a public record. If not, one option
is a way to undo the latest bust before `finish()`. That would also need changes to the order
hash and to how clients replay `Eliminated` events.

## Low

### 8. Season end dates are not enforced

Tournaments can be created and filled in a season whose `endsAt` has passed. Only
`closeSeason()` stops new tournaments. Either enforce the date or document it as informational.

### 9. A credited eliminator can become a no-show

While late registration is open, a player credited with a knockout can still be marked as a
no-show. This contradicts the rule in `eliminate()` that an eliminator must have played.

**Suggested fix:** record that an entry has been credited, and refuse to mark it as a no-show.

### 10. Two type errors in the tests

`npx tsc --noEmit` fails at `test/Paymaster.test.ts:76` and `test/Reconstruction.test.ts:198`.
The tests still pass.

## Housekeeping

- `.env` has a commented-out private key on line 2, which was printed in a Claude Code session
  during the review. Replace it if it controls anything of value, then delete the line.

## Fixed on 2026-12-21

These fixes are in the source only. Contracts already deployed keep the old behaviour.

- A busted player could re-enter a freezeout while late registration was open.
- `closeLateReg()` could be called before the start, which let the closed field shrink and
  blocked no-show removal.
