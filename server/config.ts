import { fileURLToPath } from 'node:url';
import { Asset, Networks } from '@stellar/stellar-sdk';

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** Testnet only: the vault has not been audited, so it should not hold real money. */
export const NETWORK = {
  passphrase: Networks.TESTNET,
  rpc: 'https://soroban-testnet.stellar.org',
  horizon: 'https://horizon-testnet.stellar.org',
  explorer: 'https://stellar.expert/explorer/testnet',
};

/** Circle's own testnet USDC. */
export const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');

/** Reads the bills. Runs in this process; nothing is sent anywhere. */
export const MODEL = {
  name: 'Qwen3.5 2B',
  url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  path: process.env.COUNTERSIGN_MODEL ?? root('models/qwen3.5-2b-q4_k_m.gguf'),
};

export const PATHS = {
  data: process.env.COUNTERSIGN_DATA ?? root('data'),
  desk: root('dist/desk'),
  wasm: root('contracts/wasm/vault.wasm'),
};

export const PORT = Number(process.env.PORT ?? 4410);
