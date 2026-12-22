# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**Fishing Line** (`fishing-line` in code): notary for live Texas Hold'em freezeout tournaments, deployable on either of two backends: smart contracts on zkSync Era (Hardhat + TypeScript, Solidity 0.8.24, OpenZeppelin 5, zksolc 1.5.18), or a Node server storing everything in SQLite. `web/` is the app, for both. `README.md` covers deployment and use; the contract NatSpec documents the rules.

Use Node 22 or later (`nvm use`): `better-sqlite3` crashes on 21, so `npm test` as a whole needs 22 too.

## Commands

```
npm run compile                      # hardhat compile
npm test                             # all tests, on default Hardhat EVM network (zksync: false)
npx hardhat test test/Knockouts.test.ts            # one file
npx hardhat test --grep "claiming a username"      # one test by name
npm run test:aa                      # real sponsored-tx e2e (test/Sponsored.anvil.test.ts); needs anvil-zksync on :8011. Run ONLY this file on that network: the other suites use Hardhat Network helpers
npm run gas                          # scripts/gas.ts benchmark (FIELD=8 to change field size)
npm run deploy:local | deploy:sepolia              # deploy/001_deploy_core.ts
npm run typecheck                    # tsc --noEmit
npm run abi                          # regenerate ledger/contract/abi.ts after changing a contract
npm run server:build                 # compile the SQLite server to dist/ (needed before the next two)
npm run server                       # run it; settings in .env.server (see .env.server.example)
npm run server:admin -- <command>    # superuser | revoke | password | backup [--editable] | swap [--apply]
ACTION=export|check|redeploy FILE=x.json npx hardhat run scripts/manager-history.ts   # correct a past result on zkSync
npm run web:build                    # web app into web/build. In web/: npm run check | test | test:e2e (both backends; needs both builds and port 8011)
npm run paymaster                    # scripts/paymaster-admin.ts (ACTION=status|fund|withdraw|budget|operator|pause|unpause)
```

Deploy needs `DEPLOYER_PRIVATE_KEY` (in `.env`, gitignored); `paymaster-admin` uses `PRIVATE_KEY`. Optional deploy env: `OWNER`, `PAYMASTER_FUNDING`, `COOLDOWN`, `MAX_SPONSORED_GAS`, `DAILY_BUDGET`, `NEWCOMERS_PER_DAY`. Deploy writes addresses to `deployments/<network>.json`, which is committed and read by `paymaster-admin`.

## Architecture

Three contracts in `contracts/`, all `Ownable2Step` (the owner is the "superuser"):

- **PlayerRegistry** — maps pseudonymous `userId` (derived from username + a namespace constant, never from an address) to the controlling smart account, so identity survives a TournamentManager redeploy. Supports account recovery and deactivation.
- **TournamentManager** — seasons and tournaments with a status machine (Registering → Running → Finished → Locked, or Cancelled), per-entry status, and directors. It depends on the registry via the `IPlayerRegistry` interface declared in the same file.
- **TournamentPaymaster** — sponsors gas so players and directors hold no ETH. Closed by default: each (target, selector) pair is opened to one audience (newcomer, registered player, or operator), with a per-sender, per-call cooldown, a max-gas cap, a daily spending budget, and a daily number of newcomers. Operators skip audience and cooldown, so directors must be operators. Accounts with their own code are refused unless the owner approves the code hash. `refusalFor()` says why a call would be declined; `ContractLedger` asks before sending. Superuser-only calls (`lockResults`, `createSeason`, `createTournament`) are deliberately NOT allowlisted. The deploy script's selector lists must be kept in sync when adding player/director functions.

The same application runs on either backend:

- **`ledger/`** (browser-safe) — the `Ledger` interface in `types.ts`, implemented by `ContractLedger` (zkSync) and `HttpLedger` (SQLite server). `createLedger(config)` picks one from a deployment file's `backend` field; a file without it means zkSync. `verify.ts` rebuilds standings from events, `submit.ts` sends a long elimination order in resumable parts.
- **`server/`** — SQLite mode only. `sqliteLedger.ts` holds the rules, `auth.ts` passwords and sessions, `app.ts` the HTTP API. It reads `.env.server`, never `.env`, which holds the deployer key.
- Sign-in and account recovery differ by backend, so they are on the two classes, not on `Ledger`.
- **What each guarantees:** on zkSync nobody can rewrite a result. In SQLite mode the hashes and the append-only event table catch mistakes, but whoever controls the server can rewrite everything.

- **`web/`** — SvelteKit 3 static app with its own `package.json` (newer TypeScript); it imports `../ledger` as `$ledger`, whose ethers comes from the root `node_modules`. `club.ts` derives everything shown from one `events()` call, then polls for newer ones; `restarts()` notices a swapped history. Points and rankings exist only here (`points.ts`), with no old versions. The director's busts wait in localStorage (`pending.ts`) and go through `submitOrder`, so sending twice is harmless. Contract code is imported only in zkSync mode. The clock, blind levels, pauses, seating plan and sound settings are kept only in the director's browser (`room.svelte.ts`, with the rules in `clock.ts` and `seating.ts`), never in the ledger or on the server; the `/t/<id>/screen` page reads them from the same browser. Levels and table sizes are set on `/t/<id>/setup` and fixed at the start. `/stats` is an empty placeholder. Texts are in `i18n.svelte.ts`, English and French. The look is copied from PokerApp (navy and gold, dark by default): colours and shared classes in `app.css`, no CSS framework. `static/theme.js` applies the saved theme before drawing. Fonts are bundled because the content policy allows no other site.

Design invariants that span files:

- **`server/sqliteLedger.ts` mirrors the contracts**: same checks, same order, same error names, same events and hashes. Change a rule in one and change the other; `test/backend/Parity.test.ts` runs the same random calls on both and fails if they differ (`SEED=`, `ROUNDS=` to replay or widen).

- **Places are derived, never stored.** The manager keeps only the elimination order (as a running keccak hash fold of `(prevHash, entryIdx, by)`, emitted via `Eliminated` events) and field size; `placeOf()` computes places. Clients rebuild standings by replaying events and verify against the on-chain hash — `foldOrder()` in `ledger/hash.ts` mirrors the fold, so changing the hash encoding in `eliminate()` breaks it.
- **Storage packing is load-bearing.** Struct field order is chosen so hot-path data shares slots (see `@dev` comments on `Player`, `Season`, and the tournament/entry structs). Reordering fields costs gas; `hardhat.config.ts` emits `storageLayout`.
- `by == 65535` (`NO_ELIMINATOR`) is the sentinel for a bust with no credited knockout; entry indexes are capped below it.
- A player has one entry per tournament, reused after a withdrawal or no-show.
- **A locked result never changes in place** (there is no `amend`). Corrections replay an edited history: `beginImport`/`replay`/`sealImport` on a new, empty `TournamentManager` (`scripts/manager-history.ts`), or `server/swap.ts` on SQLite. Both go through `Step` in `ledger/history.ts`; a new state-changing function needs a `Step`, an `Action` (same order in both) and a `SqliteLedger.replay` case.
- Replayed events carry their original time in a preceding `Replayed(at)` event; `ContractLedger.events()` applies it. Tournament dates come from `TournamentStarted`, so never read block times directly.
- `undoElimination()` takes back only the latest bust, only while Running; the caller supplies the previous hash. Replaying events must handle `EliminationUndone`.
- Usernames: the rule in `PlayerRegistry._checkUsername` and `ledger/username.ts` must match.
- Schedules/blind levels are intentionally off-chain; the chain only records that the director closed late registration.

## Testing notes

Default-network tests cannot run real native AA. `Paymaster.test.ts` impersonates the bootloader (`0x8001`) to exercise allowlist/cooldown/gas-cap/fee logic; bootloader magic/context handling is covered by `Sponsored.anvil.test.ts`, which sends real type-113 txs from zero-ETH wallets. Declined sponsored txs behave oddly there: estimation runs with `maxFeePerGas` 0 and at max gas (so set a high `maxSponsoredGas` to see named reverts, and fee-balance failures only show as a tx that is never mined). The paymaster hardcodes `BOOTLOADER_FORMAL_ADDRESS` instead of importing `Constants.sol`, which does not compile under vanilla solc.

`typechain-types/`, `artifacts/`, `cache/` are generated and gitignored. The stray `2026-10-02-...caveat...txt` in the root is a pasted transcript, not project source.
