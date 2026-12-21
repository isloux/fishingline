# Open issues

From the code review of 2026-12-21. All ten issues it found have been addressed in the source.
What follows is what is still open or worth knowing.

**Contracts already deployed keep the old behaviour.** The contracts changed, so a deployment
needs all three replaced; usernames claimed on an old registry do not carry over.

## Still to do

- **Test on Sepolia.** The paymaster now reads the registry and the sender's code during
  validation. This works on anvil-zksync but has not been run on a public network.
- **Passkey accounts are not sponsored yet.** Only plain accounts are, unless their code hash is
  approved with `setApprovedAccountCode`. Before approving a smart account such as zkSync SSO,
  check that it can only execute the call it declares. A proxy whose owner can change its
  implementation cannot promise that.
- **Replace the key in `.env`.** The commented-out private key on line 2 was printed in a Claude
  Code session during the review. Replace it if it controls anything of value, then delete it.

- **Passkey sign-in for mainnet.** On zkSync the app keeps the player's key in the browser, so it
  refuses any network but the local node and Sepolia.

## Accepted limits

- **One directing device at a time.** If two phones record different busts, the app stops and asks
  the director to discard the ones that no longer fit.

- **An abuser can still use up a day.** The daily budget bounds the money lost, not the
  disruption: whoever exhausts the budget, or the 100 newcomer claims, blocks sponsorship until
  midnight UTC. Deactivate abusive players, or `ACTION=pause`.
- **A mistake found after `finish()`** cannot be undone in place. Correct the history and swap the
  database, or redeploy the `TournamentManager`: see the README.
- **The superuser can supersede a contract.** Results cannot change inside one, but clients follow
  whichever address they are given. `replaces()` and the old contract show what was changed.
- **SQLite mode** catches accidents, but whoever runs the server can rewrite its records.

## Fixed

| # | Issue | How |
|---|---|---|
| 1 | Anyone could drain the paymaster | Audience per call, plain accounts only, daily budget, newcomer limit |
| 2 | Usernames accepted any bytes | 3 to 31 of letters, digits, `_`, `.`, `-` |
| 3 | Cooldown blocked new players | One cooldown per call |
| 4 | Directors without ETH could not cancel | Sponsored |
| 5 | `AMOUNT=0` withdrew everything | Refused; `AMOUNT=all` to empty it |
| 6 | Entry list could be flooded | A returning player reuses their entry |
| 7 | A mistaken bust could not be corrected | `undoElimination`, latest first, before `finish()` |
| 8 | Season end dates not enforced | No tournament is created or started after the end |
| 9 | A credited eliminator could become a no-show | Refused |
| 10 | Type errors in the tests | Fixed |

Also fixed the same day: re-entry after a bust, and closing registration before the start.
