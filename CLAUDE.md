# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

On-chain notary for live Texas Hold'em freezeout tournaments on zkSync Era (Hardhat + TypeScript, Solidity 0.8.24, OpenZeppelin 5, zksolc 1.5.18). No README; the contract NatSpec is the real documentation.

## Commands

```
npm run compile                      # hardhat compile
npm test                             # all tests, on default Hardhat EVM network (zksync: false)
npx hardhat test test/Knockouts.test.ts            # one file
npx hardhat test --grep "claiming a username"      # one test by name
npm run test:aa                      # real sponsored-tx e2e (test/Sponsored.anvil.test.ts); needs anvil-zksync on :8011. Run ONLY this file on that network: the other suites use Hardhat Network helpers
npm run gas                          # scripts/gas.ts benchmark (FIELD=8 to change field size)
npm run deploy:local | deploy:sepolia              # deploy/001_deploy_core.ts
npm run paymaster                    # scripts/paymaster-admin.ts (ACTION=status|fund|withdraw|operator|pause|unpause)
```

Deploy needs `DEPLOYER_PRIVATE_KEY` (in `.env`, gitignored); `paymaster-admin` uses `PRIVATE_KEY`. Optional deploy env: `OWNER`, `PAYMASTER_FUNDING`, `COOLDOWN`, `MAX_SPONSORED_GAS`. Deploy writes addresses to `deployments/<network>.json`, which is committed and read by `paymaster-admin`.

## Architecture

Three contracts in `contracts/`, all `Ownable2Step` (the owner is the "superuser"):

- **PlayerRegistry** — maps pseudonymous `userId` (derived from username + a namespace constant, never from an address) to the controlling smart account, so identity survives a TournamentManager redeploy. Supports account recovery and deactivation.
- **TournamentManager** — seasons and tournaments with a status machine (Registering → Running → Finished → Locked, or Cancelled), per-entry status, and directors. It depends on the registry via the `IPlayerRegistry` interface declared in the same file.
- **TournamentPaymaster** — sponsors gas so players and directors hold no ETH. Closed by default: an allowlist of (target, selector) pairs, per-sender cooldown (operators exempt), and a max-gas cap. Superuser-only calls (`lockResults`, `amend`, `createSeason`, `createTournament`) are deliberately NOT allowlisted. The deploy script's selector list must be kept in sync when adding player/director functions.

Design invariants that span files:

- **Places are derived, never stored.** The manager keeps only the elimination order (as a running keccak hash fold of `(prevHash, entryIdx, by)`, emitted via `Eliminated` events) and field size; `placeOf()` computes places. Clients rebuild standings by replaying events and verify against the on-chain hash — `test/Reconstruction.test.ts` mirrors the fold in `foldOrder()`, so changing the hash encoding in `eliminate()` breaks it.
- **Storage packing is load-bearing.** Struct field order is chosen so hot-path data shares slots (see `@dev` comments on `Player`, `Season`, and the tournament/entry structs). Reordering fields costs gas; `hardhat.config.ts` emits `storageLayout`.
- `by == 65535` (`NO_ELIMINATOR`) is the sentinel for a bust with no credited knockout; entry indexes are capped below it.
- Schedules/blind levels are intentionally off-chain; the chain only records that the director closed late registration.

## Testing notes

Default-network tests cannot run real native AA. `Paymaster.test.ts` impersonates the bootloader (`0x8001`) to exercise allowlist/cooldown/gas-cap/fee logic; bootloader magic/context handling is covered by `Sponsored.anvil.test.ts`, which sends real type-113 txs from zero-ETH wallets. Declined sponsored txs behave oddly there: estimation runs with `maxFeePerGas` 0 and at max gas (so set a high `maxSponsoredGas` to see named reverts, and fee-balance failures only show as a tx that is never mined). The paymaster hardcodes `BOOTLOADER_FORMAL_ADDRESS` instead of importing `Constants.sol`, which does not compile under vanilla solc.

`typechain-types/`, `artifacts/`, `cache/` are generated and gitignored. The stray `2026-10-02-...caveat...txt` in the root is a pasted transcript, not project source.
