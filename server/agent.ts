/**
 * Takes a bill from the inbox to a payment waiting for approval: read it, check
 * it, line it up. It works through the bills one at a time and stops at the
 * first thing that doesn't add up.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Bill, BillFields, Step } from '../shared/api.ts';
import * as chain from './chain.ts';
import { checkBill } from './checks.ts';
import { mediaTypeOf, readDocument } from './document.ts';
import { UserError, explain } from './errors.ts';
import { readFields } from './reader.ts';
import { billFile, data, save } from './store.ts';

let queue: Promise<void> = Promise.resolve();

export function addBill(fileName: string, file: Uint8Array): Bill {
  requireVault();
  const mediaType = mediaTypeOf(file);
  const sha256 = createHash('sha256').update(file).digest('hex');
  const bill: Bill = {
    id: randomUUID(),
    fileName,
    mediaType,
    sha256,
    addedAt: new Date().toISOString(),
    state: 'reading',
    text: '',
    scanned: false,
    fields: null,
    correctedByHand: false,
    steps: [],
  };
  writeFileSync(billFile(bill.id), file, { mode: 0o600 });
  data.bills.unshift(bill);
  save();
  enqueue(bill);
  return bill;
}

/** Checks a stopped or cancelled bill again, optionally with corrected details. */
export function recheck(id: string, corrected?: BillFields) {
  const bill = findBill(id);
  if (bill.state !== 'stopped' && bill.state !== 'cancelled') {
    throw new UserError('Only a stopped bill can be checked again.');
  }
  if (corrected) {
    bill.fields = corrected;
    bill.correctedByHand = true;
  }
  bill.state = 'reading';
  save();
  enqueue(bill);
}

export async function cancelBill(id: string) {
  const bill = findBill(id);
  if (bill.state !== 'waiting') throw new UserError('This bill has no payment waiting.');
  await chain.cancel(requireVault(), BigInt(bill.paymentId!));
  bill.state = 'cancelled';
  save();
}

export function removeBill(id: string) {
  const bill = findBill(id);
  if (bill.state !== 'stopped' && bill.state !== 'cancelled') {
    throw new UserError('Only a stopped or cancelled bill can be removed.');
  }
  data.bills.splice(data.bills.indexOf(bill), 1);
  save();
  rmSync(billFile(id), { force: true });
}

export function markPaid(bill: Bill, tx?: string) {
  bill.state = 'paid';
  bill.paidTx = tx;
  save();
}

/** Bills that were being read when the app last closed. */
export function resume() {
  for (const bill of data.bills.filter((bill) => bill.state === 'reading').reverse()) enqueue(bill);
}

export function findBill(id: string): Bill {
  const bill = data.bills.find((bill) => bill.id === id);
  if (!bill) throw new UserError('That bill is no longer here.');
  return bill;
}

export function requireVault(): string {
  if (!data.vault) throw new UserError('Set up your vault first.');
  return data.vault;
}

function enqueue(bill: Bill) {
  queue = queue.then(() => work(bill));
}

async function work(bill: Bill) {
  bill.steps = [];
  try {
    await handle(bill, requireVault());
  } catch (error) {
    // Already lined up: only the last look-up failed, and the payment stands.
    if (bill.state === 'waiting') console.error(error);
    else stop(bill, { result: 'stop', title: 'Could not finish', detail: explain(error) });
  }
  save();
}

async function handle(bill: Bill, vault: string) {
  const twin = data.bills.find(
    (other) => other !== bill && other.sha256 === bill.sha256 && ['waiting', 'paid'].includes(other.state),
  );
  if (twin) {
    stop(bill, {
      result: 'stop',
      title: 'Already handled',
      detail: `This is the same file as ${twin.fileName}, which ${twin.state === 'paid' ? 'has been paid' : 'is waiting for approval'}.`,
    });
    return;
  }

  if (!bill.text) {
    Object.assign(bill, await readDocument(readFileSync(billFile(bill.id)), bill.mediaType));
    save();
  }
  if (!bill.fields) {
    bill.fields = await readFields(bill.text);
    save();
  }

  const [rules, suppliers, balance] = await Promise.all([
    chain.overview(vault),
    chain.suppliers(vault),
    chain.balance(vault),
  ]);
  const { steps, payment } = await checkBill({
    ...bill,
    ...rules,
    fields: bill.fields,
    suppliers,
    balance,
    alreadyUsed: async (supplierId, invoice) => {
      const id = await chain.invoicePayment(vault, supplierId, invoice);
      return id !== null && !(await isUnclaimed(vault, id));
    },
  });
  bill.steps = steps;
  if (!payment) {
    bill.state = 'stopped';
    return;
  }

  const { supplier, amount, invoice } = payment;
  // Pick up an unclaimed payment for this invoice, or clear it away if it was for another amount.
  const earlier = await chain.invoicePayment(vault, supplier.id, invoice);
  if (earlier !== null && (await chain.payment(vault, earlier)).amount !== amount) {
    await chain.cancel(vault, earlier);
  }
  const reuse = earlier !== null && (await isUnclaimed(vault, earlier));
  const { id, tx } = reuse ? { id: earlier, tx: undefined } : await chain.stage(vault, supplier.id, amount, invoice);
  Object.assign(bill, {
    state: 'waiting',
    supplierId: supplier.id,
    supplierName: supplier.name,
    payTo: supplier.payTo,
    amount: amount.toString(),
    paymentId: id.toString(),
    stagedTx: tx,
    paidTx: undefined,
    expiresAt: undefined,
  } satisfies Partial<Bill>);
  save();
  bill.expiresAt = (await chain.payment(vault, id)).expiresAt;
}

/**
 * True for a payment that was lined up on Stellar but never recorded here,
 * because the connection dropped before the answer came back.
 */
async function isUnclaimed(vault: string, id: bigint): Promise<boolean> {
  if (data.bills.some((bill) => bill.paymentId === id.toString() && bill.state !== 'cancelled')) return false;
  return (await chain.payment(vault, id)).status === 'staged';
}

function stop(bill: Bill, step: Step) {
  bill.steps.push(step);
  bill.state = 'stopped';
}
