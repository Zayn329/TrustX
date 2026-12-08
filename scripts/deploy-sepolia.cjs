require('./load-env.cjs');
const hre = require('hardhat');

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for a real Sepolia deployment`);
  return value;
}

function resolveOracleSignerAddress(ethers, fallbackAddress) {
  const explicit = process.env.ORACLE_SIGNER_ADDRESS?.trim();
  if (explicit) {
    if (!ethers.isAddress(explicit) || explicit === ethers.ZeroAddress) {
      throw new Error('ORACLE_SIGNER_ADDRESS must be a valid non-zero EVM address');
    }
    return ethers.getAddress(explicit);
  }
  const privKey = process.env.ORACLE_SIGNER_PRIVATE_KEY?.trim();
  if (privKey) {
    if (!/^0x[a-fA-F0-9]{64}$/.test(privKey) || /^0x0{64}$/.test(privKey)) {
      throw new Error('ORACLE_SIGNER_PRIVATE_KEY must be a 32-byte hex private key');
    }
    return new ethers.Wallet(privKey).address;
  }
  return fallbackAddress;
}

async function deployContract(hre, contractName, args = []) {
  const Factory = await hre.ethers.getContractFactory(contractName);
  const contract = await Factory.deploy(...args);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  const deploymentTx = contract.deploymentTransaction();
  if (!deploymentTx) throw new Error(`${contractName} deployment transaction was not created`);
  const receipt = await deploymentTx.wait();
  if (!receipt) throw new Error(`${contractName} deployment receipt was not available`);
  const bytecode = await hre.ethers.provider.getCode(address);
  if (bytecode === '0x') throw new Error(`${contractName} address has no contract bytecode`);
  return {
    contract,
    info: {
      address,
      deploymentTxHash: deploymentTx.hash,
      deploymentBlock: receipt.blockNumber
    }
  };
}

async function main() {
  if (!process.env.SEPOLIA_RPC_URL && !process.env.VITE_RPC_URL) {
    throw new Error('SEPOLIA_RPC_URL or VITE_RPC_URL is required for a real Sepolia deployment');
  }
  const privateKey = required('DEPLOYER_PRIVATE_KEY');
  if (!/^0x[a-fA-F0-9]{64}$/.test(privateKey) || /^0x0{64}$/.test(privateKey)) {
    throw new Error('DEPLOYER_PRIVATE_KEY must be a 32-byte hex private key');
  }

  const network = await hre.ethers.provider.getNetwork();
  if (network.chainId !== 11155111n) {
    throw new Error(`Expected Sepolia chain ID 11155111, received ${network.chainId}`);
  }

  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) throw new Error('No deployer signer configured');

  const verifierAddress = process.env.VERIFIER_ADDRESS || deployer.address;
  if (!hre.ethers.isAddress(verifierAddress) || verifierAddress === hre.ethers.ZeroAddress) {
    throw new Error('VERIFIER_ADDRESS must be a valid non-zero EVM address');
  }

  const oracleSignerAddress = resolveOracleSignerAddress(hre.ethers, deployer.address);

  // Deploy in dependency order: ProofRegistry & ReputationRegistry -> TrustBountyEscrow -> DisputeArbitration
  const proofRegistry = await deployContract(hre, 'ProofRegistry');
  const reputationRegistry = await deployContract(hre, 'ReputationRegistry', [verifierAddress]);
  const trustBountyEscrow = await deployContract(hre, 'TrustBountyEscrow', [
    oracleSignerAddress,
    proofRegistry.info.address,
    reputationRegistry.info.address
  ]);
  const disputeArbitration = await deployContract(hre, 'DisputeArbitration');

  // Authorize TrustBountyEscrow to perform atomic reputation updates on ReputationRegistry
  const authTx = await reputationRegistry.contract.setAuthorizedEscrow(trustBountyEscrow.info.address);
  const authReceipt = await authTx.wait();
  if (!authReceipt || authReceipt.status !== 1) {
    throw new Error('Failed to wire ReputationRegistry.setAuthorizedEscrow(TrustBountyEscrow)');
  }

  const deployments = {
    ProofRegistry: proofRegistry.info,
    ReputationRegistry: reputationRegistry.info,
    TrustBountyEscrow: trustBountyEscrow.info,
    DisputeArbitration: disputeArbitration.info
  };

  console.log(JSON.stringify({
    network: 'sepolia',
    chainId: network.chainId.toString(),
    deployer: deployer.address,
    verifier: verifierAddress,
    oracleSigner: oracleSignerAddress,
    authorizedEscrowTxHash: authTx.hash,
    deployments,
    nextEnvironmentValues: [
      `ORACLE_SIGNER_ADDRESS=${oracleSignerAddress}`,
      `ESCROW_CONTRACT_ADDRESS=${deployments.TrustBountyEscrow.address}`,
      `VITE_TRUST_BOUNTY_ESCROW_ADDRESS=${deployments.TrustBountyEscrow.address}`,
      `VITE_REPUTATION_REGISTRY_ADDRESS=${deployments.ReputationRegistry.address}`,
      `VITE_DISPUTE_ARBITRATION_ADDRESS=${deployments.DisputeArbitration.address}`,
      `VITE_PROOF_REGISTRY_ADDRESS=${deployments.ProofRegistry.address}`
    ]
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
