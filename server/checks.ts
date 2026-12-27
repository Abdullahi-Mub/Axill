/**
 * The rules a bill must pass before a payment is prepared. Plain code with no
 * AI in it: the AI's reading is treated as a claim and tested against the
 * document and the supplier list.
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

export async function checkBill(input: CheckInput): Promise<CheckResult> {
  const steps: Step[] = [];
  const add = (result: Step['result'], title: string, detail: string) => steps.push({ result, title, detail });
  const finish = (payment: CheckResult['payment'] = null): CheckResult => ({ steps, payment });

  const { fields, text } = input;
  const invoice = fields.invoice.trim();
  const amount = parseAmount(fields.amount);

  // 1. Did the AI read what the bill really says?
  if (input.correctedByHand) {
    add('note', 'Details typed by you', 'These were not compared with the document.');
  } else {
    const problem = misread(input, amount);
    if (problem) {
      add('stop', 'The reading is not certain', problem);
      return finish();
    }
    add('ok', 'Reading matches the document', 'The supplier, invoice number and total all appear in the bill.');
  }
  if (!/\d/.test(invoice)) {
    add('stop', 'No invoice number', 'Without one, a repeat of this bill could not be caught.');
    return finish();
  }
  if (amount === null || amount <= 0n) {
    add('stop', 'No clear total', `“${fields.amount}” can’t be read as an amount to pay.`);
    return finish();
  }

  // 2. Is it from a supplier we know?
  const active = input.suppliers.filter((row) => row.active);
  const matches = active.filter((row) => nameKey(row.name) === nameKey(fields.supplier));
  const addresses = findAddresses(text);
  const supplier = matches.find((row) => addresses.valid.includes(row.payTo)) ?? matches[0];
  if (!supplier) {
    const owner = active.find((row) => addresses.valid.includes(row.payTo));
    add(
      'stop',
      'Unknown supplier',
      owner
        ? `The bill says it is from “${fields.supplier}”, but its payment address belongs to ${owner.name}.`
        : `“${fields.supplier}” is not on your supplier list.`,
    );
    return finish();
  }
  add('ok', 'Known supplier', `${supplier.name} is on your supplier list.`);

  // 3. Does it ask for payment to the address we have for them?
  const others = addresses.valid.filter((found) => found !== supplier.payTo);
  const damaged = addresses.damaged.filter(
    (found) => !(input.scanned && differences(found, supplier.payTo) <= 4),
  );
  if (others.length > 0) {
    add(
      'stop',
      'Payment address does not match',
      `The bill asks for payment to ${others[0]}, but the address you have for ${supplier.name} is ${supplier.payTo}. Contact them the way you normally do, not through this bill.`,
    );
    return finish();
  }
  if (damaged.length > 0) {
    add('stop', 'Payment address is not valid', `The bill shows ${damaged[0]}, which is not a real Stellar address.`);
    return finish();
  }
  if (addresses.valid.length > 0) {
    add('ok', 'Payment address matches', `It is the address you have for ${supplier.name}.`);
  } else {
    add('note', 'No payment address read', `The payment will go to the address you already have for ${supplier.name}.`);
  }

  // 4. Currency
  const currency = fields.currency.trim().toUpperCase();
  if (currency === 'USD' || currency === '$' || currency === 'US$') {
    add('note', 'Billed in US dollars', 'It will be paid in the same amount of USDC.');
  } else if (currency !== 'USDC') {
    add('stop', 'Not a USDC bill', `The bill is in ${currency || 'an unknown currency'}. This vault pays in USDC only.`);
    return finish();
  }

  // 5. Has it been used before?
  if (await input.alreadyUsed(supplier.id, invoice)) {
    add('stop', 'Already handled', `Invoice ${invoice} from ${supplier.name} has been used before.`);
    return finish();
  }
  add('ok', 'Not a repeat', `Invoice ${invoice} has not been used before for ${supplier.name}.`);

  // 6. Do the vault's rules allow it?
  if (amount > input.perPayment) {
    add(
      'stop',
      'Over the limit',
      `The bill is for ${formatAmount(amount)} USDC. The vault pays at most ${formatAmount(input.perPayment)} at a time.`,
    );
    return finish();
  }
  add('ok', 'Within the vault’s limit', `At most ${formatAmount(input.perPayment)} USDC for one payment.`);
  if (input.spentToday + amount > input.perDay) {
    add('note', 'Over today’s limit', 'You can prepare it now, but the vault will not pay it until tomorrow (UTC).');
  }
  if (amount > input.balance) {
    add('note', 'Not enough in the vault', `It holds ${formatAmount(input.balance)} USDC. Add more before approving.`);
  }
  return finish({ supplier, amount, invoice });
}

/** Says what is wrong with the AI's reading, or null if the document backs it up. */
function misread({ fields, text }: CheckInput, amount: bigint | null): string | null {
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
