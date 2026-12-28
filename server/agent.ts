/**
 * Takes a bill from the inbox to a payment waiting for approval: read it, check
 * it, line it up. It works through the bills one at a time and stops at the
 * first thing that doesn't add up.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Bill, BillFields, Step } from '../shared/api.ts';
import * as chain from './chain.ts';
import { checkBill, checkHistory, checkReading, checkSupplier, isStopped, type CheckInput } from './checks.ts';
import { mediaTypeOf, readDocument } from './document.ts';
import { UserError, explain } from './errors.ts';
import * as ledger from './ledger.ts';
import { runAgent } from './model.ts';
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
    trail: [],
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
  bill.trail = [];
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
  const [rules, suppliers, balance] = await Promise.all([
    chain.overview(vault),
    ledger.suppliers(vault),
    chain.balance(vault),
  ]);
  const input = (fields: BillFields): CheckInput => ({
    ...bill,
    ...rules,
    fields,
    suppliers,
    balance,
    alreadyUsed: async (supplierId, invoice) => {
      const id = await chain.invoicePayment(vault, supplierId, invoice);
      return id !== null && !(await isUnclaimed(vault, id));
    },
  });

  // A person's typed details need no reading, so the agent has nothing to do.
  const worry = bill.correctedByHand ? null : await letAgentWork(bill, input);
  if (!bill.fields) throw new UserError('The AI could not make sense of this bill.');

  // Every check runs here, whatever the agent looked at or decided.
  const { steps, payment } = await checkBill(input(bill.fields));
  bill.steps = steps;
  if (!payment) {
    bill.state = 'stopped';
    return;
  }
  if (worry) {
    stop(bill, { result: 'stop', title: 'The AI wants you to look', detail: worry });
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
 * Lets the AI work through the bill with its tools. Returns its reason if it
 * chose to stop. The agent can hold a bill back, but never wave one through.
 */
async function letAgentWork(bill: Bill, input: (fields: BillFields) => CheckInput): Promise<string | null> {
  const did = (what: string, steps: Step[]): string => {
    const answer = steps.map((step) => `${step.result === 'stop' ? 'FAILED' : 'Passed'}: ${step.title}. ${step.detail}`);
    bill.trail.push(`${what}: ${isStopped(steps) ? lowerFirst(steps.at(-1)!.title) : 'passed'}`);
    save();
    return answer.join('\n');
  };
  const NOT_READ = 'FAILED: use record_details first.';

  bill.fields = null;
  const outcome = await runAgent(bill.text, {
    record(fields) {
      const again = bill.fields !== null;
      bill.fields = fields;
      const steps = checkReading(input(fields));
      return { accepted: !isStopped(steps), message: did(again ? 'Read the bill again' : 'Read the bill', steps) };
    },
    supplier() {
      if (!bill.fields) return NOT_READ;
      return did('Looked up the supplier', checkSupplier(input(bill.fields)).steps);
    },
    async history() {
      if (!bill.fields) return NOT_READ;
      const { supplier } = checkSupplier(input(bill.fields));
      if (!supplier) return 'FAILED: the supplier has not passed check_supplier.';
      return did('Looked for an earlier payment', await checkHistory(input(bill.fields), supplier));
    },
  });
  bill.trail.push(outcome.decision === 'prepare' ? 'Asked to prepare the payment' : 'Decided to stop');
  return outcome.decision === 'stop' ? outcome.reason || 'It gave no reason.' : null;
}

const lowerFirst = (text: string) => text[0]!.toLowerCase() + text.slice(1);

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
