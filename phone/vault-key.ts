/**
 * The approval key. It is made on this phone, stored encrypted with the
 * passcode, and decrypted only for the moment it signs.
 */
import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { fromBase64, toBase64 } from '../shared/bytes.ts';
import { publicKeyFrom, sign } from '../shared/key.ts';

const STORE = 'countersign-key';
const ROUNDS = 600_000;

export interface SavedKey {
  salt: string;
  iv: string;
  sealed: string;
  publicKey: string;
  /** Made while the phone was online, for trying the app out. */
  practice: boolean;
  /** The one vault this phone approves for, set by its first approval. */
  vault?: string;
}

export function savedKey(): SavedKey | null {
  const saved = localStorage.getItem(STORE);
  return saved ? (JSON.parse(saved) as SavedKey) : null;
}

export function newSeed(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

export function seedToWords(seed: Uint8Array): string[] {
  return entropyToMnemonic(seed, wordlist).split(' ');
}

/** Throws if a word is wrong or missing. */
export function wordsToSeed(words: string): Uint8Array {
  const seed = mnemonicToEntropy(words.trim().toLowerCase().split(/\s+/).join(' '), wordlist);
  if (seed.length !== 32) throw new Error('Expected 24 words');
  return seed;
}

export async function saveKey(seed: Uint8Array, passcode: string, practice: boolean): Promise<SavedKey> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const lock = await lockFrom(passcode, salt);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, lock, Uint8Array.from(seed));
  const key: SavedKey = {
    salt: toBase64(salt),
    iv: toBase64(iv),
    sealed: toBase64(new Uint8Array(sealed)),
    publicKey: toBase64(publicKeyFrom(seed)),
    practice,
  };
  store(key);
  // Ask the browser not to clear this under storage pressure.
  void navigator.storage?.persist?.();
  return key;
}

/** Throws if the passcode is wrong. */
export async function signWith(key: SavedKey, passcode: string, message: Uint8Array): Promise<Uint8Array> {
  const lock = await lockFrom(passcode, fromBase64(key.salt));
  const opened = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(key.iv) },
    lock,
    fromBase64(key.sealed),
  );
  const seed = new Uint8Array(opened);
  try {
    return sign(seed, message);
  } finally {
    seed.fill(0);
  }
}

export function tieToVault(key: SavedKey, vault: string): SavedKey {
  const tied = { ...key, vault };
  store(tied);
  return tied;
}

export function eraseKey() {
  localStorage.removeItem(STORE);
}

function store(key: SavedKey) {
  localStorage.setItem(STORE, JSON.stringify(key));
}

async function lockFrom(passcode: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passcode), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ROUNDS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
