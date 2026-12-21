# Poker tournament ledger

A record of live Texas Hold'em freezeout tournaments: who entered, and the order in which they
were eliminated. Finishing places are derived from that order, and a locked result cannot be
changed, only amended on the record.

The same application runs on either of two backends:

| | zkSync Era | SQLite server |
|---|---|---|
| Where records live | Three smart contracts | One database file |
| Who can rewrite them | Nobody | Whoever runs the server |
| Sign-in | The player's account key | Username and password |
| Who pays | A paymaster you fund pays players' gas | Nobody, you host the server |

There is **no web interface** in this repository. A frontend would use the library in
[`ledger/`](ledger/). Read [OPEN_ISSUES.md](OPEN_ISSUES.md) before deploying for real.

## Install

You need Node 22 or later. Older versions crash when loading the SQLite library.

```bash
nvm use          # reads .nvmrc
npm ci
npm run compile
```

## Roles

- **Superuser:** creates seasons and tournaments, assigns directors, locks and amends results.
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
| `STATIC_DIR` | none | Folder of a built frontend to serve from the same address |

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

The steps are the same on both backends.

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
- A mistake can be undone only before `finish`. After the lock, `amend` publishes a correction.
- A director can `cancelTournament` before it is finished.
- No tournament can be created or started after its season ends.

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

Without a frontend, you can use the HTTP API. Every method is a `POST` to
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

The SQLite backend mirrors the contracts' rules. Change both together;
`test/backend/Parity.test.ts` fails if they differ. [CLAUDE.md](CLAUDE.md) describes the design.
