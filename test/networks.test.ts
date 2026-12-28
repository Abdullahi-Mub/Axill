import { Networks, StrKey, hash } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { chooseNetwork } from '../server/network.ts';
import { NETWORKS, networkOf, overCap } from '../shared/networks.ts';

const idOf = (passphrase: string) => Uint8Array.from(hash(new TextEncoder().encode(passphrase)));
const real = { AXILL_NETWORK: 'mainnet', AXILL_ACCEPT_UNAUDITED: 'yes' };

describe('choosing a network', () => {
  it('uses the test network unless told otherwise', () => {
    expect(chooseNetwork({}).id).toBe('testnet');
    expect(chooseNetwork({ AXILL_ACCEPT_UNAUDITED: 'yes' }).real).toBe(false);
  });
  it('needs both settings for real money', () => {
    expect(() => chooseNetwork({ AXILL_NETWORK: 'mainnet' })).toThrow(/audited/);
    expect(() => chooseNetwork({ ...real, AXILL_ACCEPT_UNAUDITED: 'no' })).toThrow(/audited/);
    expect(chooseNetwork(real).real).toBe(true);
  });
  it('stops on a misspelt network', () => {
    expect(() => chooseNetwork({ AXILL_NETWORK: 'Mainnet' })).toThrow(/must be/);
  });
  it('takes another server, but only over https', () => {
    expect(chooseNetwork({ ...real, AXILL_RPC: 'https://rpc.example' }).rpc).toBe('https://rpc.example');
    expect(() => chooseNetwork({ AXILL_RPC: 'http://rpc.example' })).toThrow(/https/);
  });
});

describe('network details', () => {
  it('match Stellar’s own', () => {
    expect(NETWORKS.testnet.passphrase).toBe(Networks.TESTNET);
    expect(NETWORKS.mainnet.passphrase).toBe(Networks.PUBLIC);
    for (const { usdcIssuer } of Object.values(NETWORKS)) expect(StrKey.isValidEd25519PublicKey(usdcIssuer)).toBe(true);
  });
  it('are found from the id in a request', () => {
    expect(networkOf(idOf(Networks.TESTNET))?.id).toBe('testnet');
    expect(networkOf(idOf(Networks.PUBLIC))?.id).toBe('mainnet');
    expect(networkOf(idOf(Networks.FUTURENET))).toBeUndefined();
  });
});

describe('the cap on real money', () => {
  const { perPayment, perDay } = NETWORKS.mainnet.cap!;
  it('allows up to the cap and no more', () => {
    expect(overCap(NETWORKS.mainnet, perPayment, perDay)).toBeNull();
    expect(overCap(NETWORKS.mainnet, perPayment + 1n, perDay)).toMatch(/audited/);
    expect(overCap(NETWORKS.mainnet, perPayment, perDay + 1n)).toMatch(/audited/);
  });
  it('leaves test money alone', () => expect(overCap(NETWORKS.testnet, 10n ** 20n, 10n ** 20n)).toBeNull());
});
