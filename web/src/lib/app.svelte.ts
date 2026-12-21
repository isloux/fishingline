import type { ContractLedger } from "$ledger/contract/contractLedger";
import { HttpLedger } from "$ledger/http/httpLedger";
import { LedgerError, type LedgerEvent, type Me } from "$ledger/types";
import { buildClub, restarts, type Club, type Tournament } from "./club";
import { date, t } from "./i18n.svelte";

const POLL_MS = 10_000;
/** anvil-zksync and zkSync Sepolia. A key in the browser is no way to hold real money. */
const TEST_CHAINS = [260, 300];

interface ZkConfig {
  backend?: "zksync";
  chainId?: number;
  rpcUrl: string;
  deployBlock?: number;
  contracts: { PlayerRegistry: string; TournamentManager: string; TournamentPaymaster?: string };
}

class App {
  ledger = $state.raw<HttpLedger | ContractLedger | null>(null);
  me = $state.raw<Me | null>(null);
  ready = $state(false);
  online = $state(true);
  /** Error code of the last failed action. */
  error = $state("");
  busy = $state(false);
  /** Identifies the deployment, for what is kept on this device. */
  id = "";

  #events = $state.raw<LedgerEvent[]>([]);
  club: Club = $derived(buildClub(this.#events));
  #zk: ZkConfig | null = null;
  #loading: Promise<boolean> | null = null;

  async init() {
    try {
      const res = await fetch("/ledger.json", { cache: "no-store" });
      const config = await res.json();
      if (config.backend === "sqlite") {
        this.id = "sqlite";
        this.ledger = new HttpLedger({ apiUrl: config.apiUrl });
      } else {
        this.#zk = config as ZkConfig;
        this.id = this.#zk.contracts.TournamentManager.toLowerCase();
        this.ledger = await this.#connect();
        this.#events = this.#cached();
      }
    } catch (e) {
      console.error(e);
      this.online = false;
      return;
    }
    await Promise.all([this.refresh(), this.refreshMe()]);
    this.ready = true;
  }

  poll() {
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (this.ready) void this.refresh();
      else void this.init();
    }, POLL_MS);
    return () => clearInterval(timer);
  }

  /** Fetches what is new. False when the server could not be reached. */
  refresh(): Promise<boolean> {
    this.#loading ??= this.#fetchNew().finally(() => (this.#loading = null));
    return this.#loading;
  }

  /** As refresh(), but certain to include everything recorded before the call. */
  async refreshAfter(): Promise<boolean> {
    if (this.#loading) await this.#loading;
    return this.refresh();
  }

  async #fetchNew(): Promise<boolean> {
    const ledger = this.ledger;
    if (!ledger) return false;
    try {
      const known = this.#events;
      const afterSeq = known.at(-1)?.seq;
      const next = await ledger.events(afterSeq === undefined ? {} : { afterSeq });
      if (restarts(known, next)) this.#events = await ledger.events();
      else if (next.length) this.#events = [...known, ...next];
      if (next.length) this.#cache();
      this.online = true;
      return true;
    } catch (e) {
      console.warn(e);
      this.online = false;
      return false;
    }
  }

  async refreshMe() {
    try {
      this.me = (await this.ledger?.me()) ?? null;
    } catch (e) {
      console.warn(e);
    }
  }

  /** Runs an action, then shows its effect or its error. True when it worked. */
  async act(action: () => Promise<unknown>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.error = "";
    try {
      await action();
      return true;
    } catch (e) {
      this.error = e instanceof LedgerError ? e.code : "BackendError";
      console.warn(e);
      return false;
    } finally {
      // After a failure too: the action may have been recorded although the reply was lost.
      await this.refreshAfter();
      this.busy = false;
    }
  }

  // --------------------------------------------------------------- names

  player = (id: string) => this.club.players.get(id)?.name ?? "?";
  account = (account: string) =>
    [...this.club.players.values()].find((p) => p.account === account)?.name ?? `${account.slice(0, 10)}…`;
  title(x: Tournament): string {
    return x.number !== null ? t("tournamentN", { n: x.number }) : `${t("tournamentNew")} #${x.id}`;
  }
  when = (x: Tournament) => (x.startedAt !== null ? date(x.startedAt) : t("notStarted"));

  // -------------------------------------------------------------- zkSync
  // The contract code is large, so it is loaded only on deployments that need it.

  get key(): string | null {
    return localStorage.getItem("key");
  }

  async #connect(): Promise<ContractLedger> {
    const { ContractLedger } = await import("$ledger/contract/contractLedger");
    const { Provider, Wallet } = await import("zksync-ethers");
    const zk = this.#zk!;
    const provider = new Provider(zk.rpcUrl);
    return new ContractLedger({
      provider,
      signer: this.key ? new Wallet(this.key, provider) : undefined,
      registry: zk.contracts.PlayerRegistry,
      manager: zk.contracts.TournamentManager,
      paymaster: zk.contracts.TournamentPaymaster,
      fromBlock: zk.deployBlock,
    });
  }

  /** Null makes a new key. */
  async useKey(key: string | null) {
    const { Provider, Wallet } = await import("zksync-ethers");
    // Ask the node: the configuration could be wrong.
    const { chainId } = await new Provider(this.#zk!.rpcUrl).getNetwork();
    if (!TEST_CHAINS.includes(Number(chainId))) throw new LedgerError("WrongNetwork");
    let wallet;
    try {
      wallet = key ? new Wallet(key.trim()) : Wallet.createRandom();
    } catch {
      throw new LedgerError("InvalidKey");
    }
    localStorage.setItem("key", wallet.privateKey);
    this.ledger = await this.#connect();
    await this.refreshMe();
  }

  async forgetKey() {
    localStorage.removeItem("key");
    this.me = null;
    this.ledger = await this.#connect();
  }

  /** Reading a long history from a node is slow, and what was read never changes. */
  #cached(): LedgerEvent[] {
    try {
      return JSON.parse(localStorage.getItem(`events:${this.id}`) ?? "[]");
    } catch {
      return [];
    }
  }
  #cache() {
    if (!this.#zk) return;
    try {
      localStorage.setItem(`events:${this.id}`, JSON.stringify(this.#events));
    } catch {
      // full: it is only a cache
    }
  }
}

export const app = new App();
