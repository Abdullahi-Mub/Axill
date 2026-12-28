import { NETWORKS, type Network } from '../shared/networks.ts';

/**
 * Real money takes two deliberate settings, because the vault has not been
 * audited. A misspelt one stops the app instead of quietly choosing for you.
 */
export function chooseNetwork(env: Record<string, string | undefined>): Network {
  const name = env.AXILL_NETWORK || 'testnet';
  if (name !== 'testnet' && name !== 'mainnet') {
    throw new Error(`AXILL_NETWORK must be "testnet" or "mainnet", not "${name}".`);
  }
  const network = NETWORKS[name];
  if (network.real && env.AXILL_ACCEPT_UNAUDITED !== 'yes') {
    throw new Error(
      'Mainnet uses real USDC, and the vault has not been audited. A mistake in it could lose the money for good.\n' +
        'If you accept that, set AXILL_ACCEPT_UNAUDITED=yes as well.',
    );
  }
  const rpc = env.AXILL_RPC || network.rpc;
  if (!rpc.startsWith('https://')) throw new Error('AXILL_RPC must start with https://');
  return { ...network, rpc };
}
