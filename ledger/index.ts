import type { Provider, Signer } from "ethers";
import { ContractLedger } from "./contract/contractLedger";
import { HttpLedger } from "./http/httpLedger";
import { LedgerError } from "./types";

export * from "./types";
export * from "./hash";
export * from "./history";
export * from "./order";
export * from "./submit";
export * from "./username";
export * from "./verify";
export { ContractLedger, HttpLedger };

/**
 * Which backend a deployment runs on. This is the content of deployments/<name>.json, or
 * of /ledger.json as served in SQLite mode. A file without `backend` predates the choice
 * and is a zkSync one.
 */
export type LedgerConfig =
  | {
      backend?: "zksync";
      contracts: { PlayerRegistry: string; TournamentManager: string; TournamentPaymaster?: string };
      deployBlock?: number;
    }
  | { backend: "sqlite"; apiUrl?: string };

export interface LedgerRuntime {
  /** zkSync only, required there. */
  provider?: Provider;
  /** zkSync only: the player's account. Leave out for read-only use. */
  signer?: Signer;
  /** SQLite only, for tests and scripts. */
  fetch?: typeof fetch;
}

/** The result's `kind` tells the two apart where sign-in differs. */
export function createLedger(config: LedgerConfig, runtime: LedgerRuntime = {}): ContractLedger | HttpLedger {
  if (config.backend === "sqlite") return new HttpLedger({ apiUrl: config.apiUrl, fetch: runtime.fetch });
  if (config.backend !== undefined && config.backend !== "zksync") {
    throw new LedgerError("InvalidConfig", `unknown backend: ${(config as any).backend}`);
  }
  if (!runtime.provider) throw new LedgerError("InvalidConfig", "the zksync backend needs a provider");
  return new ContractLedger({
    provider: runtime.provider,
    signer: runtime.signer,
    registry: config.contracts.PlayerRegistry,
    manager: config.contracts.TournamentManager,
    paymaster: config.contracts.TournamentPaymaster,
    fromBlock: config.deployBlock,
  });
}
