const assert = require('node:assert/strict');
const { ethers } = require('hardhat');

const ATTESTATION_TYPES = {
  OracleVerificationAttestation: [
    { name: 'escrowId', type: 'uint256' },
    { name: 'bountyId', type: 'uint256' },
    { name: 'reportIdHash', type: 'bytes32' },
    { name: 'proofHash', type: 'bytes32' },
    { name: 'researcherDidHash', type: 'bytes32' },
    { name: 'researcherAddress', type: 'address' },
    { name: 'verdict', type: 'uint8' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' }
  ]
};

describe('TrustBountyEscrow (Phase 3 EIP-712 Oracle Enforcement)', function () {
  async function deployFixture() {
    const [owner, oracleSigner, company, researcher, other, newOracleSigner] = await ethers.getSigners();

    const ProofRegistry = await ethers.getContractFactory('ProofRegistry');
    const proofRegistry = await ProofRegistry.deploy();

    const ReputationRegistry = await ethers.getContractFactory('ReputationRegistry');
    const reputationRegistry = await ReputationRegistry.deploy(owner.address);

    const TrustBountyEscrow = await ethers.getContractFactory('TrustBountyEscrow');
    const escrow = await TrustBountyEscrow.deploy(
      oracleSigner.address,
      await proofRegistry.getAddress(),
      await reputationRegistry.getAddress()
    );

    await reputationRegistry.connect(owner).setAuthorizedEscrow(await escrow.getAddress());

    const network = await ethers.provider.getNetwork();
    const escrowAddress = await escrow.getAddress();

    return {
      owner,
      oracleSigner,
      newOracleSigner,
      company,
      researcher,
      other,
      proofRegistry,
      reputationRegistry,
      escrow,
      chainId: network.chainId,
      escrowAddress
    };
  }

  async function anchorProof(proofRegistry, researcherSigner, bountyId, proofHash, researcherDid, nonce = 1n) {
    const domain = {
      name: 'Trust Engine Protocol',
      version: '1.0',
      chainId: (await ethers.provider.getNetwork()).chainId,
      verifyingContract: await proofRegistry.getAddress()
    };
    const types = {
      ProofAnchor: [
        { name: 'researcherDid', type: 'string' },
        { name: 'bountyId', type: 'string' },
        { name: 'proofHash', type: 'bytes32' },
        { name: 'nonce', type: 'uint256' }
      ]
    };
    const sig = await researcherSigner.signTypedData(domain, types, {
      researcherDid,
      bountyId: bountyId.toString(),
      proofHash,
      nonce
    });
    await proofRegistry.connect(researcherSigner).anchorProof(bountyId, proofHash, researcherDid, sig, nonce);
  }

  async function signAttestation(signer, chainId, verifyingContract, attestation) {
    return signer.signTypedData(
      {
        name: 'TrustXOracleAttestation',
        version: '1',
        chainId,
        verifyingContract
      },
      ATTESTATION_TYPES,
      attestation
    );
  }

  async function createFundedScenario(ctx, { bountyId = 101n, reportId = 'rep-1', researcherDid = 'did:trust:0xresearcher1', amountEth = '0.05' } = {}) {
    const proofHash = ethers.keccak256(ethers.toUtf8Bytes(`proof-${reportId}`));
    const reportIdHash = ethers.keccak256(ethers.toUtf8Bytes(reportId));
    const researcherDidHash = ethers.keccak256(ethers.toUtf8Bytes(researcherDid));

    await anchorProof(ctx.proofRegistry, ctx.researcher, bountyId, proofHash, researcherDid, 1n);
    await ctx.escrow.connect(ctx.company).createEscrow(bountyId, { value: ethers.parseEther(amountEth) });
    const latestBlock = await ethers.provider.getBlock('latest');
    const deadline = BigInt(latestBlock.timestamp + 3600);

    const attestation = {
      escrowId: 1n,
      bountyId,
      reportIdHash,
      proofHash,
      researcherDidHash,
      researcherAddress: ctx.researcher.address,
      verdict: 1,
      nonce: 1001n,
      deadline
    };

    const signature = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, attestation);
    return { attestation, signature, researcherDid, proofHash, reportIdHash };
  }

  it('1 & 2. Authorized Oracle signer creates a valid attestation and permits eligible company payout + atomic reputation update', async function () {
    const ctx = await deployFixture();
    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);

    const beforeBalance = await ethers.provider.getBalance(ctx.researcher.address);
    const tx = await ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, signature);
    const receipt = await tx.wait();
    const afterBalance = await ethers.provider.getBalance(ctx.researcher.address);

    assert.equal(afterBalance - beforeBalance, ethers.parseEther('0.05'));

    const stored = await ctx.escrow.escrows(1);
    assert.equal(stored.status, 2n); // Released
    assert.equal(stored.researcherAddress, ctx.researcher.address);
    assert.equal(await ctx.escrow.usedNonces(attestation.nonce), true);
    assert.equal(await ctx.escrow.usedReportAttestations(attestation.reportIdHash), true);

    // Reputation updated atomically
    const rep = await ctx.reputationRegistry.getReputation(researcherDid);
    assert.equal(rep.trustScore, 53n);
    assert.equal(rep.verifiedCount, 1n);
    assert.equal(await ctx.reputationRegistry.awardedReports(attestation.reportIdHash), true);
    assert.ok(receipt.logs.length >= 3);
  });

  it('3. Unauthorized signer is rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, researcherDid } = await createFundedScenario(ctx);
    const badSig = await signAttestation(ctx.other, ctx.chainId, ctx.escrowAddress, attestation);

    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, badSig),
      /Unauthorized oracle signer/
    );
  });

  it('4. Modified or forged signature is rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);
    const forgedSig = signature.slice(0, -2) + (signature.endsWith('00') ? '01' : '00');

    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, forgedSig)
    );

    // Modifying attestation payload after signing also fails
    const tampered = { ...attestation, researcherAddress: ctx.other.address };
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(tampered, researcherDid, signature),
      /Unauthorized oracle signer/
    );
  });

  it('5. Expired attestation is rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, researcherDid } = await createFundedScenario(ctx);
    const latestBlock = await ethers.provider.getBlock('latest');
    const expiredAttestation = { ...attestation, deadline: BigInt(latestBlock.timestamp - 10) };
    const sig = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, expiredAttestation);

    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(expiredAttestation, researcherDid, sig),
      /Attestation expired/
    );
  });

  it('6. Wrong chain ID or verifyingContract domain is rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, researcherDid } = await createFundedScenario(ctx);

    const wrongChainSig = await signAttestation(ctx.oracleSigner, 999999n, ctx.escrowAddress, attestation);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, wrongChainSig),
      /Unauthorized oracle signer/
    );

    const wrongContractSig = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.other.address, attestation);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, wrongContractSig),
      /Unauthorized oracle signer/
    );
  });

  it('7. Wrong escrow ID or bounty ID is rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, researcherDid } = await createFundedScenario(ctx);

    const wrongEscrow = { ...attestation, escrowId: 999n };
    const sig1 = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, wrongEscrow);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(wrongEscrow, researcherDid, sig1),
      /Escrow does not exist/
    );

    const wrongBounty = { ...attestation, bountyId: 202n };
    const sig2 = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, wrongBounty);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(wrongBounty, researcherDid, sig2),
      /Bounty ID mismatch/
    );
  });

  it('8 & 9. Wrong report ID or unanchored proof hash is rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);

    // Passing wrong DID for report
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, 'did:trust:0xwrong', signature),
      /Researcher DID mismatch/
    );

    // Unanchored proofHash is rejected
    const unanchoredProof = ethers.keccak256(ethers.toUtf8Bytes('unanchored-proof'));
    const badProofAtt = { ...attestation, proofHash: unanchoredProof, nonce: 1002n };
    const sig2 = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, badProofAtt);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(badProofAtt, researcherDid, sig2),
      /Proof not anchored in ProofRegistry/
    );
  });

  it('10. Zero researcher wallet or company self-payout is rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, researcherDid } = await createFundedScenario(ctx);

    const zeroAddrAtt = { ...attestation, researcherAddress: ethers.ZeroAddress, nonce: 1003n };
    const sigZero = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, zeroAddrAtt);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(zeroAddrAtt, researcherDid, sigZero),
      /Invalid researcher address/
    );

    const selfPayAtt = { ...attestation, researcherAddress: ctx.company.address, nonce: 1004n };
    const sigSelf = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, selfPayAtt);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(selfPayAtt, researcherDid, sigSelf),
      /Company cannot self-payout/
    );
  });

  it('11, 12, 13. Non-reproduced verdicts (not_reproduced=0, inconclusive=2, timed_out=3) cannot release escrow', async function () {
    const ctx = await deployFixture();
    const { attestation, researcherDid } = await createFundedScenario(ctx);

    for (const verdict of [0, 2, 3]) {
      const badVerdictAtt = { ...attestation, verdict, nonce: BigInt(2000 + verdict) };
      const sig = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, badVerdictAtt);
      await assert.rejects(
        ctx.escrow.connect(ctx.company).releaseEscrow(badVerdictAtt, researcherDid, sig),
        /Attestation verdict not payout-eligible/
      );
    }
  });

  it('14 & 15. Replayed attestation and duplicate escrow payout are rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);

    await ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, signature);

    // Same attestation cannot be replayed
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, signature),
      /Invalid escrow status/
    );

    // Even on a second escrow for the same bounty, the same nonce or reportIdHash cannot be reused
    await ctx.escrow.connect(ctx.company).createEscrow(101n, { value: ethers.parseEther('0.01') });
    const replayNonceAtt = { ...attestation, escrowId: 2n };
    const sigReplayNonce = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, replayNonceAtt);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(replayNonceAtt, researcherDid, sigReplayNonce),
      /Attestation nonce already used/
    );

    const replayReportAtt = { ...attestation, escrowId: 2n, nonce: 9999n };
    const sigReplayReport = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, replayReportAtt);
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(replayReportAtt, researcherDid, sigReplayReport),
      /Report attestation already consumed/
    );
  });

  it('16. Non-company address cannot authorize payout', async function () {
    const ctx = await deployFixture();
    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);

    await assert.rejects(
      ctx.escrow.connect(ctx.other).releaseEscrow(attestation, researcherDid, signature),
      /Only company can release escrow/
    );
    await assert.rejects(
      ctx.escrow.connect(ctx.researcher).releaseEscrow(attestation, researcherDid, signature),
      /Only company can release escrow/
    );
  });

  it('17. Disputed or invalid escrow cannot be released, and zero-value funding is rejected', async function () {
    const ctx = await deployFixture();
    await assert.rejects(
      ctx.escrow.connect(ctx.company).createEscrow(101n, { value: 0 }),
      /Must fund escrow with ETH/
    );

    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);
    await ctx.escrow.connect(ctx.other).raiseDispute(1n);

    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, signature),
      /Invalid escrow status/
    );
  });

  it('18. Reentrancy attempts cannot drain or duplicate payouts', async function () {
    const ctx = await deployFixture();
    const Attacker = await ethers.getContractFactory('ReentrancyAttacker');
    const attacker = await Attacker.deploy(ctx.escrowAddress);
    const attackerAddress = await attacker.getAddress();

    const bountyId = 303n;
    const researcherDid = 'did:trust:0xattacker-contract';
    const proofHash = ethers.keccak256(ethers.toUtf8Bytes('proof-reentrancy-test'));
    const reportIdHash = ethers.keccak256(ethers.toUtf8Bytes('rep-reentrancy-test'));
    const researcherDidHash = ethers.keccak256(ethers.toUtf8Bytes(researcherDid));

    await anchorProof(ctx.proofRegistry, ctx.researcher, bountyId, proofHash, researcherDid, 1n);
    await ctx.escrow.connect(ctx.company).createEscrow(bountyId, { value: ethers.parseEther('0.05') });
    // Fund a second escrow so if reentrancy succeeded it could try draining
    await ctx.escrow.connect(ctx.company).createEscrow(bountyId, { value: ethers.parseEther('0.05') });

    const latestBlock = await ethers.provider.getBlock('latest');
    const attestation = {
      escrowId: 1n,
      bountyId,
      reportIdHash,
      proofHash,
      researcherDidHash,
      researcherAddress: attackerAddress,
      verdict: 1,
      nonce: 5001n,
      deadline: BigInt(latestBlock.timestamp + 3600)
    };
    const signature = await signAttestation(ctx.oracleSigner, ctx.chainId, ctx.escrowAddress, attestation);
    await attacker.configureAttack(attestation, researcherDid, signature);

    await ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, signature);

    assert.equal(await attacker.reentrancyAttempted(), true);
    assert.equal(await attacker.reentrancySucceeded(), false);
    assert.equal(await ethers.provider.getBalance(attackerAddress), ethers.parseEther('0.05'));
    assert.equal(await ethers.provider.getBalance(ctx.escrowAddress), ethers.parseEther('0.05'));
  });

  it('22. Oracle signer rotation works and old signers are rejected', async function () {
    const ctx = await deployFixture();
    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);

    // Non-owner cannot rotate oracle signer
    await assert.rejects(
      ctx.escrow.connect(ctx.other).setOracleSigner(ctx.newOracleSigner.address)
    );

    // Owner rotates signer
    await ctx.escrow.connect(ctx.owner).setOracleSigner(ctx.newOracleSigner.address);
    assert.equal(await ctx.escrow.oracleSigner(), ctx.newOracleSigner.address);

    // Old signer's attestation is now rejected
    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, signature),
      /Unauthorized oracle signer/
    );

    // New signer's attestation succeeds
    const newSig = await signAttestation(ctx.newOracleSigner, ctx.chainId, ctx.escrowAddress, attestation);
    await ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, newSig);
    assert.equal((await ctx.escrow.escrows(1)).status, 2n);
  });

  it('23. Reverts atomically without releasing ETH if ReputationRegistry update fails', async function () {
    const ctx = await deployFixture();
    const { attestation, signature, researcherDid } = await createFundedScenario(ctx);

    // Pre-award the reportIdHash directly in ReputationRegistry via owner so the
    // escrow's atomic ReputationRegistry.updateReputation(...) call will revert.
    await ctx.reputationRegistry
      .connect(ctx.owner)
      .updateReputation(attestation.reportIdHash, researcherDid, ctx.researcher.address);

    const beforeResearcherBalance = await ethers.provider.getBalance(ctx.researcher.address);
    const beforeEscrowBalance = await ethers.provider.getBalance(ctx.escrowAddress);

    await assert.rejects(
      ctx.escrow.connect(ctx.company).releaseEscrow(attestation, researcherDid, signature),
      /reputation already awarded for report/
    );

    // Verify full atomic rollback: ETH not transferred, escrow still Funded, nonce & report not consumed
    assert.equal(await ethers.provider.getBalance(ctx.researcher.address), beforeResearcherBalance);
    assert.equal(await ethers.provider.getBalance(ctx.escrowAddress), beforeEscrowBalance);
    assert.equal((await ctx.escrow.escrows(1)).status, 0n); // Funded
    assert.equal(await ctx.escrow.usedNonces(attestation.nonce), false);
    assert.equal(await ctx.escrow.usedReportAttestations(attestation.reportIdHash), false);
  });
});
