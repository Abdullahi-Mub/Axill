/** Lets the visitor alter a real approval and see the signature stop fitting. */
import { formatAmount, parseAmount } from '../shared/amount.ts';
import { signatureFits } from '../shared/key.ts';
import { encodeRequest } from '../shared/message.ts';
import { THIEF } from './bills.ts';
import { message, payment, publicKey, request, signature } from './proof.ts';

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

export function startForge() {
  const cheque = find<HTMLFormElement>('.editable');
  const name = find<HTMLInputElement>('#forge-name');
  const amount = find<HTMLInputElement>('#forge-amount');
  const invoice = find<HTMLInputElement>('#forge-invoice');
  const address = find('#forge-address');
  const heading = find('.verdict strong');
  const detail = find('.verdict p');
  const grid = find('#bytes');
  let payTo = payment.payTo;

  const check = () => {
    const units = parseAmount(amount.value);
    const altered = encodeRequest({
      ...request,
      action: { ...payment, name: name.value, invoice: invoice.value, amount: units ?? 0n, payTo },
    });
    const fits = units !== null && signatureFits(publicKey, altered, signature);

    name.classList.toggle('changed', name.value !== payment.name);
    amount.classList.toggle('changed', units !== payment.amount);
    invoice.classList.toggle('changed', invoice.value !== payment.invoice);
    address.classList.toggle('changed', payTo !== payment.payTo);
    address.textContent = payTo.match(/.{1,4}/g)!.join(' ');
    cheque.classList.toggle('broken', !fits);

    const different = [...altered].filter((byte, i) => byte !== message[i]).length + Math.max(0, message.length - altered.length);
    heading.textContent = fits ? 'The signature fits.' : 'It doesn’t fit.';
    detail.textContent = fits
      ? 'Your browser just checked the real signature against this cheque. It fits these details and no others, and the vault accepts it only once.'
      : units === null
        ? 'That is not a clear amount, so there is nothing to check.'
        : `${different} ${different === 1 ? 'byte is' : 'bytes are'} different from what the phone signed, so the vault would pay nothing.`;
    grid.replaceChildren(
      ...[...altered].map((byte, i) => {
        const cell = document.createElement('i');
        cell.style.setProperty('--v', String(0.14 + (byte / 255) * 0.86));
        cell.classList.toggle('off', byte !== message[i]);
        return cell;
      }),
    );
    find('#bytes-count').textContent = `${altered.length} bytes.`;
  };
  const reset = () => {
    name.value = payment.name;
    amount.value = formatAmount(payment.amount);
    invoice.value = payment.invoice;
    payTo = payment.payTo;
    check();
  };

  cheque.addEventListener('input', check);
  cheque.addEventListener('submit', (event) => event.preventDefault());
  find('#forge-swap').addEventListener('click', () => {
    payTo = THIEF;
    check();
  });
  find('#forge-reset').addEventListener('click', reset);
  reset();
}
