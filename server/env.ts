import { config } from "dotenv";

// Not .env: that holds the deployer's private key, which this server has no use for.
config({ path: ".env.server", quiet: true });

export const DB_PATH = process.env.DB_PATH ?? "data/ledger.db";
