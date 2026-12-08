const assert = require('node:assert/strict');
const { ethers } = require('hardhat');

describe('ReputationRegistry (Phase 3 Idempotency & Binding)', function () {
  it('19, 20, 21. Enforces authorized caller, report-level idempotency, fixed increment, and researcher binding', async function () {
    const [owner, verifier, researcher, other] = await ethers.getSigners();
    const Registry = await ethers.getContractFactory('ReputationRegistry');
    const registry = await Registry.deploy(verifier.address);

    const reportIdHash = ethers.keccak256(ethers.toUtf8Bytes('rep-101'));
    const did = 'did:trust:0xresearcher101';

    // 20. Unauthorized caller rejected
    await assert.rejects(
      registry.connect(other).updateReputation(reportIdHash, did, researcher.address),
      /not authorized/
    );

    // 21. Authorized verifier updates reputation for the researcher
    await registry.connect(verifier).updateReputation(reportIdHash, did, researcher.address);
    const record = await registry.getReputation(did);
    assert.equal(record.trustScore, 53n);
    assert.equal(record.verifiedCount, 1n);

    const award = await registry.reportAwards(reportIdHash);
    assert.equal(award.awarded, true);
    assert.equal(award.researcherAddress, researcher.address);
    assert.equal(award.didHash, ethers.keccak256(ethers.toUtf8Bytes(did)));

    // 19. Duplicate reputation update for the same report is rejected
    await assert.rejects(
      registry.connect(verifier).updateReputation(reportIdHash, did, researcher.address),
      /reputation already awarded for report/
    );
    await assert.rejects(
      registry.connect(owner).updateReputation(reportIdHash, did, researcher.address),
      /reputation already awarded for report/
    );
  });

  it('Supports one-time pre-launch legacy score migration and locks after finalization', async function () {
    const [owner, verifier, researcher] = await ethers.getSigners();
    const Registry = await ethers.getContractFactory('ReputationRegistry');
    const registry = await Registry.deploy(verifier.address);

    const did = 'did:trust:legacy1';
    await registry.connect(owner).seedLegacyReputation(did, 88n, 11n);
    await registry.connect(owner).finalizeMigration();

    await assert.rejects(
      registry.connect(owner).seedLegacyReputation('did:trust:legacy2', 70n, 5n),
      /migration already finalized/
    );

    const report2 = ethers.keccak256(ethers.toUtf8Bytes('rep-post-migration'));
    await registry.connect(verifier).updateReputation(report2, did, researcher.address);
    const updated = await registry.getReputation(did);
    assert.equal(updated.trustScore, 91n);
    assert.equal(updated.verifiedCount, 12n);
  });
});
