/** The approval of a real paid bill, copied from Stellar by scripts/record-proof.ts. */
import { fromBase64 } from '../shared/bytes.ts';
import { decodeRequest } from '../shared/message.ts';
import saved from './proof.json' with { type: 'json' };

export const message = fromBase64(saved.message);
export const publicKey = fromBase64(saved.publicKey);
export const signature = fromBase64(saved.signature);
export const request = decodeRequest(message);
if (request.action.kind !== 'pay') throw new Error('The saved approval is not for a payment');
export const payment = request.action;
