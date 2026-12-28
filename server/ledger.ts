/**
 * The internal vendor ledger: this computer's own record of the suppliers the
 * phone approved. Bills are checked against it, and it is compared with the
 * vault's list, so neither copy is trusted alone.
 */
import type { SupplierRow } from '../shared/api.ts';
import * as chain from './chain.ts';
import { data, save, type LedgerEntry } from './store.ts';

/** Call only after the phone's signature on these details has been checked. */
export function recordApproved(name: string, payTo: string) {
  const entry = { name, payTo, approvedAt: new Date().toISOString() };
  data.ledger = [...data.ledger.filter((known) => !same(known, entry)), entry];
  save();
}

/** The vault's suppliers, each marked with when this ledger recorded its approval. */
export async function suppliers(vault: string): Promise<SupplierRow[]> {
  return (await chain.suppliers(vault)).map((row) => ({
    ...row,
    approvedAt: data.ledger.find((entry) => same(entry, row))?.approvedAt ?? null,
  }));
}

function same(a: Pick<LedgerEntry, 'name' | 'payTo'>, b: Pick<LedgerEntry, 'name' | 'payTo'>): boolean {
  return a.name === b.name && a.payTo === b.payTo;
}
