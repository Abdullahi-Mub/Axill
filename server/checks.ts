/**
 * The rules a bill must pass before a payment is prepared. Plain code with no
 * AI in it: the agent's reading is treated as a claim and tested against the
 * document, the vendor ledger and the vault. The agent can ask for any of these
 * checks along the way, and all of them run again before a payment is lined up.
 */
import { StrKey } from '@stellar/stellar-sdk';
import { formatAmount, parseAmount } from '../shared/amount.ts';
import type { BillFields, Step, SupplierRow } from '../shared/api.ts';

export interface CheckInput {
  text: string;
  scanned: boolean;
  fields: BillFields;
  correctedByHand: boolean;
  suppliers: SupplierRow[];
  perPayment: bigint;
  perDay: bigint;
  spentToday: bigint;
  balance: bigint;
  /** Asks the vault whether this supplier's invoice number is taken. */
  alreadyUsed: (supplierId: number, invoice: string) => Promise<boolean>;
}

export interface CheckResult {
  steps: Step[];
  /** Null when the bill was stopped. */
  payment: { supplier: SupplierRow; amount: bigint; invoice: string } | null;
}

const ok = (title: string, detail: string): Step => ({ result: 'ok', title, detail });
const note = (title: string, detail: string): Step => ({ result: 'note', title, detail });
const stop = (title: string, detail: string): Step => ({ result: 'stop', title, detail });
export const isStopped = (steps: Step[]) => steps.some((step) => step.result === 'stop');

export async function checkBill(input: CheckInput): Promise<CheckResult> {
  const steps = checkReading(input);
  if (isStopped(steps)) return { steps, payment: null };

  const found = checkSupplier(input);
  steps.push(...found.steps);
  if (!found.supplier) return { steps, payment: null };

  const amount = parseAmount(input.fields.amount)!;
  const invoice = invoiceNumber(input.fields);
  steps.push(...(await checkHistory(input, found.supplier)));
  if (!isStopped(steps)) steps.push(...checkRules(input, amount));
  return { steps, payment: isStopped(steps) ? null : { supplier: found.supplier, amount, invoice } };
}

/** Does the document back up what was read, and is anything missing? */
export function checkReading(input: Pick<CheckInput, 'text' | 'fields' | 'correctedByHand'>): Step[] {
  const { fields } = input;
  const amount = parseAmount(fields.amount);
  const steps: Step[] = [];
  if (input.correctedByHand) {
    steps.push(note('Details typed by you', 'These were not compared with the document.'));
  } else {
    const problem = misread(input, amount);
    if (problem) return [stop('The reading is not certain', problem)];
    steps.push(ok('Reading matches the document', 'The supplier, invoice number and total all appear in the bill.'));
  }
  if (!/\d/.test(invoiceNumber(fields))) {
    steps.push(stop('No invoice number', 'Without one, a repeat of this bill could not be caught.'));
  } else if (amount === null || amount <= 0n) {
    steps.push(stop('No clear total', `“${fields.amount}” can’t be read as an amount to pay.`));
  } else {
    steps.push(...checkCurrency(fields.currency));
  }
  return steps;
}

function checkCurrency(printed: string): Step[] {
  const currency = printed.trim().toUpperCase();
  if (currency === 'USDC') return [];
  if (['USD', '$', 'US$'].includes(currency)) {
    return [note('Billed in US dollars', 'It will be paid in the same amount of USDC.')];
  }
  return [stop('Not a USDC bill', `The bill is in ${currency || 'an unknown currency'}. This vault pays in USDC only.`)];
}

/** Is the sender on the vendor ledger, and does the bill ask for payment to their address? */
export function checkSupplier({ text, scanned, fields, suppliers }: Pick<CheckInput, 'text' | 'scanned' | 'fields' | 'suppliers'>): {
  steps: Step[];
  supplier: SupplierRow | null;
} {
  const active = suppliers.filter((row) => row.active);
  const matches = active.filter((row) => nameKey(row.name) === nameKey(fields.supplier));
  const addresses = findAddresses(text);
  const supplier = matches.find((row) => addresses.valid.includes(row.payTo)) ?? matches[0];
  const stopped = (...steps: Step[]) => ({ steps, supplier: null });

  if (!supplier) {
    const owner = active.find((row) => addresses.valid.includes(row.payTo));
    return stopped(
      stop(
        'Unknown supplier',
        owner
          ? `The bill says it is from “${fields.supplier}”, but its payment address belongs to ${owner.name}.`
          : `“${fields.supplier}” is not on your vendor ledger.`,
      ),
    );
  }
  if (!supplier.approvedAt) {
    return stopped(
      stop(
        'Ledger and vault disagree',
        `The vault lists ${supplier.name} at ${supplier.payTo}, but this computer’s ledger has no approval for those details. Confirm them with the supplier, then use Change on the Vendor ledger tab to approve them again.`,
      ),
    );
  }
  const steps = [ok('Known supplier', `${supplier.name} is on your vendor ledger, and the vault agrees.`)];

  const other = addresses.valid.find((found) => found !== supplier.payTo);
  if (other) {
    return stopped(
      ...steps,
      stop(
        'Payment address does not match',
        `The bill asks for payment to ${other}, but the address you have for ${supplier.name} is ${supplier.payTo}. Contact them the way you normally do, not through this bill.`,
      ),
    );
  }
  const damaged = addresses.damaged.find((found) => !(scanned && differences(found, supplier.payTo) <= 4));
  if (damaged) {
    return stopped(...steps, stop('Payment address is not valid', `The bill shows ${damaged}, which is not a real Stellar address.`));
  }
  steps.push(
    addresses.valid.length > 0
      ? ok('Payment address matches', `It is the address you have for ${supplier.name}.`)
      : note('No payment address read', `The payment will go to the address you already have for ${supplier.name}.`),
  );
  return { steps, supplier };
}

/** Has this invoice been handled before? */
export async function checkHistory(
  { fields, alreadyUsed }: Pick<CheckInput, 'fields' | 'alreadyUsed'>,
  supplier: SupplierRow,
): Promise<Step[]> {
  const invoice = invoiceNumber(fields);
  if (await alreadyUsed(supplier.id, invoice)) {
    return [stop('Already handled', `Invoice ${invoice} from ${supplier.name} has been used before.`)];
  }
  return [ok('Not a repeat', `Invoice ${invoice} has not been used before for ${supplier.name}.`)];
}

/** Would the vault's own policies allow it? */
function checkRules(input: CheckInput, amount: bigint): Step[] {
  const limit = formatAmount(input.perPayment);
  if (amount > input.perPayment) {
    return [stop('Over the limit', `The bill is for ${formatAmount(amount)} USDC. The vault pays at most ${limit} at a time.`)];
  }
  const steps = [ok('Within the vault’s limit', `At most ${limit} USDC for one payment.`)];
  if (input.spentToday + amount > input.perDay) {
    steps.push(note('Over today’s limit', 'You can prepare it now, but the vault will not pay it until tomorrow (UTC).'));
  }
  if (amount > input.balance) {
    steps.push(note('Not enough in the vault', `It holds ${formatAmount(input.balance)} USDC. Add more before approving.`));
  }
  return steps;
}

/** Without hidden characters, which the phone would refuse to show. */
function invoiceNumber(fields: BillFields): string {
  return fields.invoice.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
}

/** Says what is wrong with the AI's reading, or null if the document backs it up. */
function misread({ fields, text }: Pick<CheckInput, 'fields' | 'text'>, amount: bigint | null): string | null {
  if (!plain(fields.supplier)) return 'The AI could not tell who sent this bill.';
  if (!plain(text).includes(plain(fields.supplier))) {
    return `The AI read the supplier as “${fields.supplier}”, but the document doesn’t say that.`;
  }
  if (plain(fields.invoice) && !plain(text).includes(plain(fields.invoice))) {
    return `The AI read the invoice number as “${fields.invoice}”, but the document doesn’t say that.`;
  }
  if (amount === null) return `The AI read the total as “${fields.amount}”, which is not a clear amount.`;

  const lines = text.split('\n');
  if (!lines.some((line) => amountsIn(line).includes(amount))) {
    return `The AI read the total as ${fields.amount}, but that number is not in the document.`;
  }
  const labelled = lines.flatMap((line, i) => {
    if (!/\b(total|amount due|balance due|amount payable|to pay)\b/i.test(line)) return [];
    if (/\b(sub-?\s?total|total (tax|vat|discount|items|hours|qty|quantity))\b/i.test(line)) return [];
    const here = amountsIn(line);
    return here.length > 0 ? here : amountsIn(lines[i + 1] ?? '');
  });
  if (labelled.length > 0 && !labelled.includes(amount)) {
    return `The AI read the total as ${fields.amount}, but the bill’s total line says something else.`;
  }
  return null;
}

function amountsIn(line: string): bigint[] {
  return (line.match(/\d[\d.,]*/g) ?? []).map(parseAmount).filter((value) => value !== null);
}

/** Every Stellar address in the text, even if a line break splits it. */
export function findAddresses(text: string): { valid: string[]; damaged: string[] } {
  const isValid = (value: string) =>
    StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value) || StrKey.isValidMed25519PublicKey(value);

  const joined = text.replace(/\s+/g, '');
  const valid = new Set<string>();
  for (const { index } of joined.matchAll(/[GCM]/g)) {
    for (const length of [56, 69]) {
      const candidate = joined.slice(index, index + length);
      if (candidate.length === length && isValid(candidate)) valid.add(candidate);
    }
  }
  const damaged = (text.match(/\b[GC][A-Z0-9]{49,59}\b/g) ?? []).filter((found) => !isValid(found));
  return { valid: [...valid], damaged };
}

function differences(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  return [...a].filter((char, i) => char !== b[i]).length;
}

/** Letters and digits only, in one case. */
function plain(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** "Brightpath Design Ltd." and "BRIGHTPATH DESIGN LIMITED" are the same supplier. */
function nameKey(name: string): string {
  const words = name.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  while (words.length > 1 && /^(ltd|limited|inc|llc|plc|gmbh|corp|co)$/.test(words.at(-1)!)) words.pop();
  return words.join('');
}
