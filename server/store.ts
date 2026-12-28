import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bill } from '../shared/api.ts';
import { PATHS } from './config.ts';

export interface LedgerEntry {
  name: string;
  payTo: string;
  approvedAt: string;
}

interface Data {
  vault?: string;
  bills: Bill[];
  /** The internal vendor ledger: every supplier record the phone has approved. */
  ledger: LedgerEntry[];
}

const file = join(PATHS.data, 'desk.json');
const files = join(PATHS.data, 'bills');
mkdirSync(files, { recursive: true, mode: 0o700 });

export const data: Data = { bills: [], ledger: [], ...read<Partial<Data>>(file) };

export function save() {
  writePrivate(file, JSON.stringify(data, null, 2));
}

export function billFile(id: string): string {
  return join(files, id);
}

/** Returns the parsed file, or null if there isn't one yet. A damaged file throws. */
export function read<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Writes beside the file, then swaps it in, so a crash can't leave half a file. */
export function writePrivate(path: string, contents: string) {
  writeFileSync(`${path}.new`, contents, { mode: 0o600 });
  renameSync(`${path}.new`, path);
}
