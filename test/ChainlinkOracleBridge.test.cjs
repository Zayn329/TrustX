const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const solc = require('solc');
const { ethers } = require('hardhat');

function compileDeprecatedBridge() {
  const sourcePath = path.resolve(__dirname, '../oracle/ChainlinkOracleBridge.sol');
  const source = fs.readFileSync(sourcePath, 'utf8');

  const input = {
    language: 'Solidity',
    sources: {
      'oracle/ChainlinkOracleBridge.sol': { content: source }
    },
    settings: {
      evmVersion: 'cancun',
      outputSelection: {
        '*': {
          '*': ['abi', 'evm.bytecode.object']
        }
      }
    }
  };

  function findImports(importPath) {
    const resolved = path.resolve(__dirname, '../node_modules', importPath);
    if (fs.existsSync(resolved)) {
      return { contents: fs.readFileSync(resolved, 'utf8') };
    }
    return { error: `File not found: ${importPath}` };
  }

  const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
  const compiled = output.contracts['oracle/ChainlinkOracleBridge.sol'].ChainlinkOracleBridge;
  return { abi: compiled.abi, bytecode: compiled.evm.bytecode.object };
}

describe('ChainlinkOracleBridge (Deprecated Access-Controlled)', function () {
  it('rejects unauthorized callers and duplicate report fulfillment', async function () {
    const [owner, fulfiller, attacker] = await ethers.getSigners();
    const { abi, bytecode } = compileDeprecatedBridge();
    const BridgeFactory = new ethers.ContractFactory(abi, bytecode, owner);
    const bridge = await BridgeFactory.deploy(fulfiller.address);
    await bridge.waitForDeployment();

    await assert.rejects(
      bridge.connect(attacker).fulfillVerification(1n, true, 100n),
      /caller is not authorized/
    );

    await bridge.connect(fulfiller).fulfillVerification(1n, true, 100n);
    const stored = await bridge.results(1n);
    assert.equal(stored.isVerified, true);
    assert.equal(stored.fulfilled, true);

    await assert.rejects(
      bridge.connect(owner).fulfillVerification(1n, false, 0n),
      /report already fulfilled/
    );
  });
});
