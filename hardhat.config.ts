import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import "@matterlabs/hardhat-zksync";

// Logic tests run on the default EVM network, where the full cheatcode and helper surface
// works. Anything touching account abstraction, paymasters or system contracts must run
// against anvil-zksync (`npx hardhat test --network anvilZkSync`), because native AA does
// not exist on stock Hardhat Network.
const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { "*": { "*": ["storageLayout"] } },
    },
  },
  zksolc: {
    version: "1.5.18",
    settings: {
      optimizer: { enabled: true },
      codegen: "yul"
    },
  },
  paths: {
    deployPaths: "deploy",
  },
  defaultNetwork: "hardhat",
  networks: {
    hardhat: {
      zksync: false,
      accounts: { count: 64 },
    },
    anvilZkSync: {
      url: "http://127.0.0.1:8011",
      ethNetwork: "localhost",
      zksync: true,
    },
    zkSyncSepolia: {
      url: "https://sepolia.era.zksync.dev",
      ethNetwork: "sepolia",
      zksync: true,
      verifyURL:
        "https://explorer.sepolia.era.zksync.dev/contract_verification",
    },
    zkSyncMainnet: {
      url: "https://mainnet.era.zksync.io",
      ethNetwork: "mainnet",
      zksync: true,
      verifyURL:
        "https://zksync2-mainnet-explorer.zksync.io/contract_verification",
    },
  },
};

export default config;
