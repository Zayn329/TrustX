import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useEscrowContract } from '../useEscrowContract';

describe('useEscrowContract (Web3 Provider & Escrow Hook)', () => {
  it('initializes disconnected wallet state', () => {
    const { result } = renderHook(() => useEscrowContract());
    expect(result.current.wallet.isConnected).toBe(false);
  });

  it('remains disconnected when window.ethereum is not present', async () => {
    // Mock window.ethereum to be undefined to simulate no web3 provider
    Object.defineProperty(window, 'ethereum', {
      value: undefined,
      configurable: true
    });

    const { result } = renderHook(() => useEscrowContract());

    await act(async () => {
      await result.current.connectWallet();
    });

    expect(result.current.wallet.isConnected).toBe(false);

    // Restore original value
    delete window.ethereum;
  });

  it('disconnects wallet resetting state to default', async () => {
    const { result } = renderHook(() => useEscrowContract());

    await act(async () => {
      await result.current.connectWallet();
    });

    act(() => {
      result.current.disconnectWallet();
    });

    expect(result.current.wallet.isConnected).toBe(false);
  });

  it('releases escrow on-chain throwing error when wallet not connected', async () => {
    const { result } = renderHook(() => useEscrowContract());

    await expect(
      result.current.releaseEscrowOnChain({
        domain: {
          name: 'TrustXOracleAttestation',
          version: '1',
          chainId: 11155111,
          verifyingContract: '0x2222222222222222222222222222222222222222'
        },
        attestation: {
          escrowId: '1',
          bountyId: '101',
          reportIdHash: `0x${'1'.repeat(64)}`,
          proofHash: `0x${'2'.repeat(64)}`,
          researcherDidHash: `0x${'3'.repeat(64)}`,
          researcherAddress: '0x1111111111111111111111111111111111111111',
          verdict: 1,
          nonce: '1001',
          deadline: Math.floor(Date.now() / 1000) + 3600
        },
        researcherDid: 'did:trust:0x1111111111111111111111111111111111111111',
        signature: `0x${'a'.repeat(130)}`,
        signerAddress: '0x3333333333333333333333333333333333333333',
        signedAt: new Date().toISOString()
      })
    ).rejects.toThrow('Wallet not connected');
  });
});
