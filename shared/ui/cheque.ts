import { formatAmount } from '../amount.ts';
import { addressText, h } from './dom.ts';

export interface ChequeDetails {
  name: string;
  payTo: string;
  amount: bigint;
  invoice: string;
  number: string;
  signed?: boolean;
}

/** The payment, drawn as a cheque. Looks the same on the desk and on the phone. */
export function cheque({ name, payTo, amount, invoice, number, signed }: ChequeDetails): HTMLElement {
  return h(
    'article',
    { class: signed ? 'cheque signed' : 'cheque' },
    h(
      'div',
      { class: 'cheque-face' },
      h('p', { class: 'cheque-number' }, `No. ${number.padStart(4, '0')}`),
      h('p', { class: 'cheque-for' }, 'For invoice ', h('b', {}, invoice)),
      h('div', { class: 'cheque-pay' }, h('span', {}, 'Pay '), h('strong', {}, name)),
      h('div', { class: 'cheque-amount' }, h('strong', {}, formatAmount(amount)), h('span', {}, 'USDC')),
      h('div', { class: 'cheque-foot' }, addressText(payTo)),
    ),
    h('p', { class: 'cheque-line' }, signed ? 'Approved on the offline phone' : 'Not signed yet'),
  );
}
