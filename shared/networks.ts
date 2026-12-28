/**
 * The two Stellar networks. Both the desk and the offline phone read this, so
 * they agree on which one means real money and on how much it may move.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { formatAmount } from './amount.ts';
import { toHex } from './bytes.ts';

export interface Network {
  id: 'testnet' | 'mainnet';
  /** Shown on every screen. */
  label: string;
  /** True where USDC is worth money. */
  real: boolean;
  passphrase: string;
  rpc: string;
  horizon: string;
  explorer: string;
  /** Circle's account that issues USDC on this network. */
  usdcIssuer: string;
  /** The most this app will move, until the vault has been audited. */
  cap: { perPayment: bigint; perDay: bigint } | null;
}

const USDC = 10_000_000n;

export const NETWORKS: Record<Network['id'], Network> = {
  testnet: {
    id: 'testnet',
    label: 'Test network',
    real: false,
    passphrase: 'Test SDF Network ; September 2015',
    rpc: 'https://soroban-testnet.stellar.org',
    horizon: 'https://horizon-testnet.stellar.org',
    explorer: 'https://stellar.expert/explorer/testnet',
    usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    cap: null,
  },
  mainnet: {
    id: 'mainnet',
    label: 'Real money',
    real: true,
    passphrase: 'Public Global Stellar Network ; September 2015',
    rpc: 'https://mainnet.sorobanrpc.com',
    horizon: 'https://horizon.stellar.org',
    explorer: 'https://stellar.expert/explorer/public',
    usdcIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    cap: { perPayment: 100n * USDC, perDay: 500n * USDC },
  },
};

/** Finds the network a request was made for, or undefined if it is neither. */
export function networkOf(networkId: Uint8Array): Network | undefined {
  const wanted = toHex(networkId);
  return Object.values(NETWORKS).find(({ passphrase }) => toHex(sha256(new TextEncoder().encode(passphrase))) === wanted);
}

/** Why these limits are too high for the network, or null if they are fine. */
export function overCap({ cap }: Network, perPayment: bigint, perDay: bigint): string | null {
  if (!cap || (perPayment <= cap.perPayment && perDay <= cap.perDay)) return null;
  return `Until the vault has been audited, Axill moves at most ${formatAmount(cap.perPayment)} USDC in one payment and ${formatAmount(cap.perDay)} in one day of real money.`;
}
