import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const NODES = {
  anvilZkSync: "http://127.0.0.1:8011",
  zkSyncSepolia: "https://sepolia.era.zksync.dev",
};

/** What the app needs to know about a zkSync deployment. */
export function ledgerJson(network, rpcUrl = NODES[network]) {
  if (!rpcUrl) throw new Error(`give the node's address for ${network}`);
  const file = fileURLToPath(new URL(`../../deployments/${network}.json`, import.meta.url));
  const { chainId, deployBlock, contracts } = JSON.parse(readFileSync(file, "utf8"));
  return { backend: "zksync", chainId, deployBlock, contracts, rpcUrl };
}

// node scripts/ledger-json.mjs <network> [node address]   writes build/ledger.json
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [network, rpcUrl] = process.argv.slice(2);
  if (!network) throw new Error("usage: node scripts/ledger-json.mjs <network> [node address]");
  const out = fileURLToPath(new URL("../build/ledger.json", import.meta.url));
  writeFileSync(out, JSON.stringify(ledgerJson(network, rpcUrl), null, 2) + "\n");
  console.log(`wrote ${out}`);
}
