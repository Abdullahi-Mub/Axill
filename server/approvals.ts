/** Turns something that needs approval into a request for the phone, and delivers the answer. */
import { fromBase64, toBase64 } from '../shared/bytes.ts';
import { parseAmount } from '../shared/amount.ts';
import type { ActionInput } from '../shared/api.ts';
import { PUBLIC_KEY_LENGTH, signatureFits } from '../shared/key.ts';
import { decodeRequest, encodeRequest, type Action } from '../shared/message.ts';
import { findBill, markPaid, requireVault } from './agent.ts';
import * as chain from './chain.ts';
import { UserError } from './errors.ts';
import { data } from './store.ts';

/** Returns the bytes for the phone to sign, base64. */
export async function prepareRequest(input: ActionInput): Promise<string> {
  const vault = requireVault();
  if (input.kind === 'pay') {
    const bill = findBill(input.billId);
    if (bill.state !== 'waiting') throw new UserError('This bill has no payment waiting.');
    const id = BigInt(bill.paymentId!);
    if ((await chain.payment(vault, id)).status === 'paid') {
      markPaid(bill);
      throw new UserError('This bill has already been paid.');
    }
    return toBase64(await chain.payMessage(vault, id));
  }
  const { nonce } = await chain.overview(vault);
  const action = await toAction(input, vault, nonce);
  return toBase64(encodeRequest({ networkId: chain.networkId, vault, action }));
}

async function toAction(
  input: Exclude<ActionInput, { kind: 'pay' }>,
  vault: string,
  nonce: bigint,
): Promise<Action> {
  switch (input.kind) {
    case 'addSupplier':
    case 'updateSupplier': {
      const name = input.name.trim();
      const payTo = input.payTo.trim();
      if (!name || new TextEncoder().encode(name).length > 64) {
        throw new UserError('The supplier name must be 1 to 64 characters long.');
      }
      if (!chain.isPayable(payTo)) throw new UserError('That is not a valid Stellar address.');
      if (!(await chain.canReceiveUsdc(payTo))) {
        throw new UserError('This address can’t receive USDC yet. The supplier needs to add USDC to their wallet first.');
      }
      return input.kind === 'addSupplier'
        ? { kind: input.kind, nonce, name, payTo }
        : { kind: input.kind, nonce, supplierId: input.supplierId, name, payTo };
    }
    case 'removeSupplier': {
      const row = (await chain.suppliers(vault)).find((row) => row.id === input.supplierId);
      if (!row?.active) throw new UserError('This supplier has already been removed.');
      return { kind: input.kind, nonce, supplierId: row.id, name: row.name, payTo: row.payTo };
    }
    case 'setLimits': {
      const [perPayment, perDay] = readLimits(input.perPayment, input.perDay);
      return { kind: input.kind, nonce, perPayment, perDay };
    }
  }
}

/** Sends the phone's signature to the vault. Returns the transaction. */
export async function deliver(request: string, signature: string): Promise<string> {
  const vault = requireVault();
  const message = fromBase64(request);
  const signed = fromBase64(signature);
  const { action } = decodeRequest(message);

  // The vault checks this too. Checking here gives a clearer answer, sooner.
  const { approver } = await chain.overview(vault);
  if (!signatureFits(approver, message, signed)) {
    throw new UserError('This approval is for a different request, or from a different phone.');
  }

  switch (action.kind) {
    case 'pay': {
      const tx = await chain.pay(vault, action.id, signed);
      const bill = data.bills.find((bill) => bill.paymentId === action.id.toString());
      if (bill) markPaid(bill, tx);
      return tx;
    }
    case 'addSupplier':
      return chain.addSupplier(vault, action.name, action.payTo, signed);
    case 'updateSupplier':
      return chain.updateSupplier(vault, action.supplierId, action.name, action.payTo, signed);
    case 'removeSupplier':
      return chain.removeSupplier(vault, action.supplierId, signed);
    case 'setLimits':
      return chain.setLimits(vault, action.perPayment, action.perDay, signed);
  }
}

export function readLimits(perPayment: string, perDay: string): [bigint, bigint] {
  const one = parseAmount(perPayment);
  const day = parseAmount(perDay);
  if (!one || !day) throw new UserError('Enter both limits as amounts, for example 500 and 2,000.');
  if (day < one) {
    throw new UserError('The daily limit must be at least as large as the limit for one payment.');
  }
  return [one, day];
}

export function readPublicKey(key: string): Uint8Array {
  const bytes = fromBase64(key);
  if (bytes.length !== PUBLIC_KEY_LENGTH) throw new UserError('That is not a key from the approval phone.');
  return bytes;
}
