import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from './bytes.ts';
import { CONTEXT } from './message.ts';

export const PUBLIC_KEY_LENGTH = 1312;
export const SIGNATURE_LENGTH = 2420;

export function publicKeyFrom(seed: Uint8Array): Uint8Array {
  return ml_dsa44.keygen(seed).publicKey;
}

export function sign(seed: Uint8Array, message: Uint8Array): Uint8Array {
  const { secretKey } = ml_dsa44.keygen(seed);
  try {
    return ml_dsa44.sign(message, secretKey, { context: CONTEXT });
  } finally {
    secretKey.fill(0);
  }
}

export function signatureFits(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  return (
    signature.length === SIGNATURE_LENGTH &&
    ml_dsa44.verify(signature, message, publicKey, { context: CONTEXT })
  );
}

/** Short code shown on both screens so a person can compare them. */
export function fingerprint(publicKey: Uint8Array): string {
  return toHex(sha256(publicKey).slice(0, 8)).toUpperCase().match(/.{4}/g)!.join(' ');
}
