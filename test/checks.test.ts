import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { checkBill, findAddresses, type CheckInput } from '../server/checks.ts';

const USDC = 10_000_000n;
const acme = Keypair.random().publicKey();
const chidi = Keypair.random().publicKey();
const thief = Keypair.random().publicKey();

const billText = (payTo = acme, total = '22.00') =>
  `Acme Design Limited\nInvoice number: AD-7\nLogo 20.50\nSubtotal 20.50\nTax 1.50\nTotal due ${total} USDC\nPay to ${payTo}`;

function input(changes: Partial<CheckInput> = {}): CheckInput {
  return {
    text: billText(),
    scanned: false,
    fields: { supplier: 'Acme Design Limited', invoice: 'AD-7', amount: '22.00', currency: 'USDC' },
    correctedByHand: false,
    suppliers: [
      { id: 1, name: 'ACME Design Ltd', payTo: acme, active: true, approvedAt: '2026-12-01' },
      { id: 2, name: 'Chidi Okafor', payTo: chidi, active: true, approvedAt: '2026-12-01' },
    ],
    perPayment: 100n * USDC,
    perDay: 150n * USDC,
    spentToday: 0n,
    balance: 500n * USDC,
    alreadyUsed: async () => false,
    ...changes,
  };
}

/** The title of the step that stopped the bill, or null if it passed. */
async function stoppedBy(changes: Partial<CheckInput>) {
  const { steps, payment } = await checkBill(input(changes));
  expect(payment === null).toBe(steps.at(-1)?.result === 'stop');
  return payment ? null : steps.at(-1)!.title;
}
const fields = (changes: Partial<CheckInput['fields']>) => ({ fields: { ...input().fields, ...changes } });

describe('an honest bill', () => {
  it('is prepared for the address on the supplier list', async () => {
    const { payment } = await checkBill(input());
    expect(payment).toMatchObject({ amount: 22n * USDC, invoice: 'AD-7', supplier: { id: 1, payTo: acme } });
  });

  it('passes when no address is printed, or a scan blurred a few letters', async () => {
    expect(await stoppedBy({ text: billText('the usual account') })).toBeNull();
    const blurred = `${acme.slice(0, 20)}0${acme.slice(21)}`;
    expect(await stoppedBy({ text: billText(blurred), scanned: true })).toBeNull();
    expect(await stoppedBy({ text: billText(blurred) })).toBe('Payment address is not valid');
  });
});

describe('stops', () => {
  it('a swapped address, even split over two lines or beside the right one', async () => {
    for (const payTo of [thief, `${thief.slice(0, 30)}\n${thief.slice(30)}`, `${acme} or ${thief}`]) {
      expect(await stoppedBy({ text: billText(payTo) })).toBe('Payment address does not match');
    }
  });

  it('a repeat', async () =>
    expect(await stoppedBy({ alreadyUsed: async () => true })).toBe('Already handled'));

  it('unknown and removed suppliers', async () => {
    const text = billText().replace('Acme Design', 'Acme Billing');
    expect(await stoppedBy({ text, ...fields({ supplier: 'Acme Billing Limited' }) })).toBe('Unknown supplier');
    const suppliers = [{ id: 1, name: 'Acme Design', payTo: acme, active: false, approvedAt: '2026-12-01' }];
    expect(await stoppedBy({ suppliers })).toBe('Unknown supplier');
  });

  it('a supplier the vault lists but this ledger never recorded', async () => {
    const suppliers = [{ ...input().suppliers[0]!, approvedAt: null }];
    expect(await stoppedBy({ suppliers })).toBe('Ledger and vault disagree');
  });

  it('readings the document does not back up', async () => {
    const uncertain = 'The reading is not certain';
    expect(await stoppedBy(fields({ amount: '900.00' }))).toBe(uncertain);
    expect(await stoppedBy(fields({ amount: '20.50' }))).toBe(uncertain); // the subtotal
    expect(await stoppedBy(fields({ invoice: 'AD-8' }))).toBe(uncertain);
    expect(await stoppedBy(fields({ supplier: 'Chidi Okafor' }))).toBe(uncertain);
    expect(await stoppedBy(fields({ supplier: '' }))).toBe(uncertain);
  });

  it('a missing invoice number', async () => {
    expect(await stoppedBy(fields({ invoice: '' }))).toBe('No invoice number');
    expect(await stoppedBy(fields({ invoice: 'Invoice' }))).toBe('No invoice number');
  });

  it('other currencies and amounts over the limit', async () => {
    expect(await stoppedBy(fields({ currency: 'NGN' }))).toBe('Not a USDC bill');
    expect(await stoppedBy({ text: billText(acme, '100.01'), ...fields({ amount: '100.01' }) })).toBe('Over the limit');
  });
});

it('keeps checking the supplier when a person corrects the details', async () => {
  const typed = { ...fields({ amount: '23.00' }), correctedByHand: true };
  expect(await stoppedBy(typed)).toBeNull();
  expect(await stoppedBy({ ...typed, text: billText(thief) })).toBe('Payment address does not match');
});

it('drops hidden characters from the invoice number', async () => {
  const hidden = { ...fields({ invoice: 'AD\u200b-7' }) };
  expect((await checkBill(input(hidden))).payment?.invoice).toBe('AD-7');
});

it('finds addresses without inventing them', () => {
  expect(findAddresses(`a ${acme} b`)).toEqual({ valid: [acme], damaged: [] });
  expect(findAddresses('GREAT SERVICE CHARGE 2026')).toEqual({ valid: [], damaged: [] });
});
