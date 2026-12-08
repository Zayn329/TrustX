// Minimal offline Hardhat config for isolated local scenario execution.
// Intentionally does NOT load .env or configure any external RPC networks.
require('@nomicfoundation/hardhat-ethers');

module.exports = {
  solidity: '0.8.26',
  defaultNetwork: 'hardhat',
  networks: {
    hardhat: {
      allowUnlimitedContractSize: false
    }
  }
};
