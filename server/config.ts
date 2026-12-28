import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Asset } from '@stellar/stellar-sdk';
import { chooseNetwork } from './network.ts';

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** The test network, unless mainnet was asked for by name. See network.ts. */
export const NETWORK = chooseNetwork(process.env);

/** Circle's own USDC on this network. */
export const USDC = new Asset('USDC', NETWORK.usdcIssuer);

/** Reads the bills. Runs in this process; nothing is sent anywhere. */
export const MODEL = {
  name: 'Qwen3.5 2B',
  url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  path: process.env.AXILL_MODEL ?? root('models/qwen3.5-2b-q4_k_m.gguf'),
};

const data = process.env.AXILL_DATA ?? root('data');

export const PATHS = {
  /** Kept apart, so a test vault and its keys can never be mistaken for a real one. */
  data: NETWORK.real ? join(data, 'mainnet') : data,
  desk: root('dist/desk'),
  wasm: root('contracts/wasm/vault.wasm'),
};

export const PORT = Number(process.env.PORT ?? 4410);
