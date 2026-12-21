# Poker tournament ledger

A record of live Texas Hold'em freezeout tournaments: who entered, and the order in which they
were eliminated. Finishing places are derived from that order, and a locked result cannot be
changed in place: see [Correcting a mistake](#correcting-a-mistake).

The same application runs on either of two backends:

| | zkSync Era | SQLite server |
|---|---|---|
| Where records live | Three smart contracts | One database file |
| Who can rewrite them | Nobody. The superuser can publish a corrected contract, beside the old one | Whoever runs the server |
| Sign-in | The player's account key | Username and password |
| Who pays | A paymaster you fund pays players' gas | Nobody, you host the server |

The web app in [`web/`](web/) runs on both, in English and French. Read
[OPEN_ISSUES.md](OPEN_ISSUES.md) before deploying for real.

## Install

You need Node 22 or later. Older versions crash when loading the SQLite library.

```bash
nvm use          # reads .nvmrc
npm ci
npm run compile
npm run web:build        # the web app, into web/build
```

## Roles

- **Superuser:** creates seasons and tournaments, assigns directors, locks results.
- **Director:** runs a tournament on the night.
- **Player:** claims a username, registers, withdraws.

## Deploy with the SQLite server

```bash
cp .env.server.example .env.server      # then edit it
npm run server:build
npm run server:admin -- superuser <name>   # asks for a password of 10 characters or more
npm run server
```

| Setting in `.env.server` | Default | Meaning |
|---|---|---|
| `DB_PATH` | `data/ledger.db` | Database file |
| `ORIGIN` | `http://localhost:3000` | The exact address people use. Writes from any other are refused |
| `PORT`, `HOST` | `3000`, `127.0.0.1` | Where the server listens |
| `TRUST_PROXY` | `false` | `true` only behind a proxy that sets `X-Forwarded-For` |
| `STATIC_DIR` | none | `web/build`, to serve the web app from the same address |

For real use:

- Put an HTTPS reverse proxy in front, and set `ORIGIN` to the `https://` address.
- Run `npm run server` under a process manager, from the project folder.
- Back up regularly. This is safe while the server runs:
  `npm run server:admin -- backup <file>`

Other account commands:

```bash
npm run server:admin -- password <name> "<reason>"   # reset a lost password; the reason is public
npm run server:admin -- revoke <name>                # remove superuser rights
```

## Deploy on zkSync

### On a local node first

Install [anvil-zksync](https://github.com/matter-labs/anvil-zksync) and start it in its own
terminal:

```bash
anvil-zksync --port 8011
```

Put a key in `.env` (never commit this file). For the local node, use the first test account
that `anvil-zksync` prints when it starts:

```
DEPLOYER_PRIVATE_KEY=0x...
```

Then:

```bash
npm run deploy:local
```

### On zkSync Sepolia

Fund the deployer account with Sepolia ETH on zkSync, put its key in `.env`, and run:

```bash
npm run deploy:sepolia
```

The paymaster has not yet been tried on a public network, so test sponsored calls there before
relying on them.

The deploy script writes the addresses to `deployments/<network>.json`. These optional
variables change its defaults:

| Variable | Default | Meaning |
|---|---|---|
| `OWNER` | the deployer | Superuser address. Use a multisig such as a Safe in production |
| `PAYMASTER_FUNDING` | `0.05` | ETH sent to the paymaster |
| `DAILY_BUDGET` | `0.01` | Most ETH spent on gas per day |
| `NEWCOMERS_PER_DAY` | `100` | Sponsored username claims per day |
| `COOLDOWN` | `60` | Seconds before a player's same call is sponsored again |
| `MAX_SPONSORED_GAS` | `3000000` | Gas ceiling of one sponsored transaction |

If `OWNER` is not the deployer, the owner must then call `acceptOwnership()` on the paymaster.

### After deploying

The scripts below take the superuser's key from `PRIVATE_KEY`. They do not read `.env`. This
keeps the key out of your shell history:

```bash
read -rs PRIVATE_KEY && export PRIVATE_KEY
```

Make each director an operator. **Without this, their calls are not sponsored.**

```bash
ACTION=operator ADDRESS=0x<director> npm run paymaster -- --network anvilZkSync
```

Open a season (90 days unless `DAYS` is set) and, if `DIRECTOR` is given, a first tournament:

```bash
DIRECTOR=0x<director> npx hardhat run scripts/create-season.ts --network anvilZkSync
```

If the superuser is a multisig, make these calls through it instead. For Sepolia, use
`--network zkSyncSepolia`.

### The web app

```bash
npm run web:build
node web/scripts/ledger-json.mjs zkSyncSepolia      # adds the contract addresses to web/build
```

Then put `web/build` on any static web host that answers unknown paths with `index.html`. Repeat
both commands after deploying again.

Each player's account is a key kept in their browser, so the app accepts keys **only on the local
node and on Sepolia**. The superuser imports their own key on the Account page, and needs ETH.

### Looking after the paymaster

```bash
npm run paymaster -- --network anvilZkSync      # balance, limits, owner
```

| `ACTION` | Other variables | Effect |
|---|---|---|
| `fund` | `AMOUNT` | Send ETH to the paymaster |
| `withdraw` | `AMOUNT` (or `all`), `ADDRESS` | Take ETH out |
| `budget` | `AMOUNT` | Change the daily budget |
| `operator` | `ADDRESS`, `ENABLE=false` to remove | Add or remove a director |
| `pause`, `unpause` | | Stop or resume sponsorship |

Only plain accounts are sponsored. Smart accounts, including passkey accounts, are refused until
the owner approves their code with `setApprovedAccountCode`. See
[OPEN_ISSUES.md](OPEN_ISSUES.md) before doing that.

## Run a tournament

The steps are the same on both backends. In the app, the superuser works from the Admin page, and
the director opens the tournament and chooses "Run this tournament". Eliminations are kept on the
director's phone until they are recorded, so a lost connection does no harm. Direct a tournament
from one device at a time.

Before the start, "Clock and tables" sets the blind levels, the breaks, the players per table and the
size of the final table. They are fixed once the tournament starts. The clock, the seating plan and the sounds then appear on the same page. All of this is
**kept only in the director's browser**, never in the ledger, so start and finish on the same device.
"Big screen" opens the clock for a projector: use a second window of that same browser, and click it
once to allow sound. Only the window used last makes sound.

| Step | Who | Call |
|---|---|---|
| 1. Claim a username | each player | zkSync: `claimUsername`. SQLite: `signUp` |
| 2. Open a season and a tournament | superuser | `createSeason`, `createTournament` |
| 3. Register | each player | `register` (or `withdraw` before the start) |
| 4. Start | director | `startTournament` |
| 5. Remove absentees | director | `markNoShow` |
| 6. Close late registration | director | `closeLateReg` |
| 7. Record eliminations, worst finish first | director | `eliminate` (`undoElimination` fixes a mistake) |
| 8. Seal the order | director | `finish` |
| 9. Validate and lock | superuser | `lockResults` |

Things to know:

- Usernames are 3 to 31 letters, digits, `_`, `.` or `-`, and are not case-sensitive. They are
  public.
- There is no re-entry after a bust.
- Players can be eliminated while late registration is still open.
- A mistake can be undone only before `finish`. After that, see
  [Correcting a mistake](#correcting-a-mistake).
- A tournament's date is that of its `TournamentStarted` event, on both backends.
- A director can `cancelTournament` before it is finished.
- No tournament can be created or started after its season ends.

## Points and ranking

The app calculates these from places and knockouts; no backend stores them. The formula is in
[`web/src/lib/points.ts`](web/src/lib/points.ts). Changing it changes past seasons too. Only locked
tournaments count, equal points share a rank, and tournaments are numbered by start date.

## Correcting a mistake

There is no way to change a finished or locked result in place. Instead, back up the whole
history, correct it, and put the corrected version in service. The history is replayed under
the normal rules, so places, counts and hashes are recalculated and an impossible history is
refused. Do this when no tournament is being played.

### SQLite

```bash
npm run server:admin -- backup fix.db --editable
# correct the `events` table of fix.db with any SQLite tool
npm run server:admin -- swap fix.db              # shows what would change
npm run server:admin -- swap fix.db --apply      # saves the current version, then swaps
```

The server keeps running. For example, to change who was knocked out in one event:

```sql
UPDATE events SET args = json_set(args, '$.entryIdx', 4) WHERE seq = 123;
```

- Edit only `events`; the seasons, tournaments and entries tables are rebuilt from it.
- To add an event, insert it with the time (`at`) at which it belongs.
- Players, passwords and superuser rights are not swapped; they stay as they are live.
- If a tournament event was recorded since the backup, the swap is refused. `--discard-newer`
  overrides that, and also lets you go back to an ordinary older backup.

### zkSync

```bash
ACTION=export FILE=fix.json npx hardhat run scripts/manager-history.ts --network <net>
# correct the steps in fix.json
ACTION=check FILE=fix.json npx hardhat run scripts/manager-history.ts --network <net>
ACTION=redeploy FILE=fix.json npx hardhat run scripts/manager-history.ts --network <net>
```

`redeploy` needs `PRIVATE_KEY`. It deploys a new `TournamentManager`, replays the history with its
original times, checks it, seals it against any further import, moves the sponsorship over, and
updates `deployments/<net>.json`. Players keep their usernames, and directors stay operators.

The old contract stays on chain, and the new one names it in `replaces()`, so anyone can compare
the two. It also still accepts calls, so give every client the new address. If the import is
interrupted, repeat the command with the `RESUME=0x...` it printed.

## Use the library

`createLedger` reads the deployment's configuration and returns the matching backend. Both offer
the calls above with the same error codes.

```ts
import { Provider, Wallet } from "zksync-ethers";
import { LedgerError, createLedger, submitOrder, verifyTournament } from "./ledger";
import deployment from "./deployments/anvilZkSync.json";

// zkSync: give a provider, and a signer to write
const provider = new Provider("http://127.0.0.1:8011");
const ledger = createLedger(
  { backend: "zksync", contracts: deployment.contracts, deployBlock: deployment.deployBlock },
  { provider, signer: new Wallet(playerKey, provider) }
);

// SQLite, in a browser served from the same address as the API:
// const ledger = createLedger(await (await fetch("/ledger.json")).json());

// Signing up is the one step that differs
if (ledger.kind === "zksync") await ledger.claimUsername("Zoe");
else await ledger.signUp("Zoe", "a long password");

try {
  await ledger.register(0);
} catch (e) {
  if (e instanceof LedgerError) console.log(e.code); // for example "AlreadyEntered"
  else throw e;
}

// Director: send the elimination order. Safe to repeat after a lost connection.
// entryIdx is the player's number in this tournament; by 65535 means nobody is credited.
await submitOrder(ledger, 0, [{ entryIdx: 2, by: 0 }, { entryIdx: 1, by: 0 }]);

// Anyone: rebuild the standings from the history and check them
const { ok, problems, standings } = await verifyTournament(ledger, 0);
```

Outside a browser, the SQLite client needs a `fetch` that keeps cookies and sends the `Origin`
header; see `browser()` in [`test/helpers/backends.ts`](test/helpers/backends.ts).

### Calling the server directly

Without the app, you can use the HTTP API. Every method is a `POST` to
`/api/ledger/<method>` with its arguments in `args`, and writes need the `Origin` header.

```bash
api() { curl -s -b jar -c jar -H 'origin: http://localhost:3000' \
  -H 'content-type: application/json' -d "$2" "http://localhost:3000/api/$1"; echo; }

api auth/login '{"username":"<superuser>","password":"<password>"}'
api ledger/me '{"args":[]}'                        # your userId
api ledger/createSeason '{"args":[1798761600,1830297599]}'   # 2027, as Unix seconds
api ledger/createTournament '{"args":[0,"<director userId>"]}'
rm jar                                             # it holds your session
```

A director must have signed up before being assigned. `auth/signup` returns their `userId`.

## Development

```bash
npm test               # all tests except the live-node ones
npm run typecheck
npm run abi            # after changing a contract
npm run gas            # gas benchmark

# sponsored transactions end to end, with anvil-zksync running on port 8011
npm run test:aa
```

To work on the app, with the server or a local node running:

```bash
cd web
npm run dev                          # SQLite server on port 3000 (API=http://... to change)
NETWORK=anvilZkSync npm run dev      # contracts of deployments/anvilZkSync.json
npm run check && npm test
```

`npm run test:e2e` plays a tournament in a real browser on both backends. Before it, run
`npm run build` here and `npm run server:build` at the top, free port 8011, and once
`npx playwright install --with-deps chromium`.

The SQLite backend mirrors the contracts' rules. Change both together;
`test/backend/Parity.test.ts` fails if they differ. [CLAUDE.md](CLAUDE.md) describes the design.
