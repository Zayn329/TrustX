import type { Bounty, Identity, VulnerabilityReport } from './types';

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/**
 * Checks whether a string is a syntactically valid, non-zero EVM address.
 */
export function isValidEvmAddress(address?: string | null): address is string {
  if (!address || typeof address !== 'string') return false;
  const trimmed = address.trim();
  return EVM_ADDRESS_REGEX.test(trimmed) && trimmed.toLowerCase() !== ZERO_ADDRESS;
}

/**
 * Derives the authoritative payout wallet address for a vulnerability report
 * from the report record or the associated researcher Identity.
 *
 * Never extracts an Ethereum address from a DID string.
 */
export function resolveAuthoritativeResearcherWallet(
  report?: VulnerabilityReport | null,
  researcher?: Identity | null
): string {
  if (!report) return '';

  // If a researcher Identity is provided, verify it matches the report's researcherId.
  if (researcher && researcher.id !== report.researcherId) {
    return '';
  }

  if (isValidEvmAddress(report.researcherWalletAddress)) {
    return report.researcherWalletAddress.trim();
  }

  if (
    researcher &&
    researcher.id === report.researcherId &&
    researcher.role === 'researcher' &&
    isValidEvmAddress(researcher.walletAddress)
  ) {
    return researcher.walletAddress.trim();
  }

  return '';
}

export interface EscrowPayoutValidationInput {
  report?: VulnerabilityReport | null;
  bounty?: Bounty | null;
  researcher?: Identity | null;
  candidateAddress?: string;
  connectedCompanyWallet?: string | null;
}

export type EscrowPayoutValidationResult =
  | { valid: true; address: string }
  | { valid: false; error: string };

/**
 * Validates that an escrow payout targets the authoritative researcher wallet
 * associated with the report/researcher and is not redirected or self-paid
 * to the company's connected wallet.
 */
export function validateEscrowPayout({
  report,
  bounty,
  researcher,
  candidateAddress,
  connectedCompanyWallet
}: EscrowPayoutValidationInput): EscrowPayoutValidationResult {
  if (!bounty || !report) {
    return { valid: false, error: 'The bounty or vulnerability report record could not be found.' };
  }

  if (report.bountyId !== bounty.id) {
    return { valid: false, error: 'Report does not belong to the target bounty.' };
  }

  if (researcher && researcher.id !== report.researcherId) {
    return { valid: false, error: 'Researcher identity does not match the report author.' };
  }

  const authoritativeAddress = resolveAuthoritativeResearcherWallet(report, researcher);
  if (!isValidEvmAddress(authoritativeAddress)) {
    return {
      valid: false,
      error: 'Researcher does not have a valid registered Ethereum wallet address for payout.'
    };
  }

  if (
    candidateAddress !== undefined &&
    candidateAddress.trim().toLowerCase() !== authoritativeAddress.toLowerCase()
  ) {
    return {
      valid: false,
      error: 'Payout address does not match the authoritative researcher wallet.'
    };
  }

  if (
    connectedCompanyWallet &&
    isValidEvmAddress(connectedCompanyWallet) &&
    authoritativeAddress.toLowerCase() === connectedCompanyWallet.toLowerCase()
  ) {
    return {
      valid: false,
      error: 'Payout rejected: researcher payout address cannot equal the connected company wallet.'
    };
  }

  return { valid: true, address: authoritativeAddress };
}
