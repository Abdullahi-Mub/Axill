import type { ActionInput, Bill, BillFields, SupplierRow, VaultView } from '../shared/api.ts';
import { formatAmount } from '../shared/amount.ts';
import { fromBase64, toBase64 } from '../shared/bytes.ts';
import { field, h } from '../shared/ui/dom.ts';
import { qrPlayer, qrScanner } from '../shared/ui/qr.ts';
import { api } from './api.ts';

const dialog = document.querySelector<HTMLDialogElement>('#dialog')!;
let cleanUp: (() => void) | undefined;

function open(...children: Node[]) {
  cleanUp?.();
  cleanUp = undefined;
  const close = h('button', { type: 'button', class: 'plain', onclick: () => dialog.close() }, 'Close');
  dialog.replaceChildren(h('div', { class: 'dialog-body' }, ...children), h('footer', {}, close));
  if (!dialog.open) dialog.showModal();
}
dialog.addEventListener('close', () => {
  cleanUp?.();
  cleanUp = undefined;
});

/** Shows the request to the phone, then reads the phone's answer. */
export async function approveOnPhone(action: ActionInput, refresh: () => Promise<void>) {
  const request = await api.request(action);
  const player = qrPlayer('request', fromBase64(request));

  open(
    h('h2', {}, 'Scan this with your offline phone'),
    h('p', {}, 'Check the details on the phone, not here. Then tap Approve.'),
    player.element,
    h('button', { type: 'button', onclick: scanAnswer }, 'I’ve approved it. Scan the phone'),
  );
  cleanUp = player.stop;

  function scanAnswer() {
    const scanner = qrScanner('signature', async (signature) => {
      open(h('h2', {}, 'Sending to the vault…'), h('p', {}, 'This takes a few seconds.'));
      try {
        await api.approve(request, toBase64(signature));
        await refresh();
        open(h('h2', {}, action.kind === 'pay' ? 'Paid' : 'Done'), h('p', {}, DONE[action.kind]));
      } catch (error) {
        await refresh().catch(() => {});
        open(
          h('h2', {}, 'The vault did not accept this'),
          h('p', { class: 'error', role: 'alert' }, (error as Error).message),
        );
      }
    });
    open(h('h2', {}, 'Hold the phone up to this camera'), scanner.element);
    cleanUp = scanner.stop;
  }
}

const DONE: Record<ActionInput['kind'], string> = {
  pay: 'The vault checked your approval and sent the USDC.',
  addSupplier: 'The supplier is on your list. Bills stopped as “Unknown supplier” can be checked again.',
  updateSupplier: 'The supplier’s details have changed. Approvals made for the old details no longer work.',
  removeSupplier: 'The vault will no longer pay this supplier.',
  setLimits: 'The vault’s new limits are in force.',
};

/** A form in the dialog. The dialog moves on, or shows why it can't. */
function openForm(heading: string, intro: string, rows: Node[], submit: string, run: () => Promise<void>) {
  const error = h('p', { class: 'error', role: 'alert' });
  const button = h('button', {}, submit);
  const form = h('form', {}, ...rows, error, button);
  form.onsubmit = async (event) => {
    event.preventDefault();
    button.disabled = true;
    button.textContent = 'Working…';
    error.textContent = '';
    try {
      await run();
    } catch (problem) {
      error.textContent = (problem as Error).message;
      button.disabled = false;
      button.textContent = submit;
    }
  };
  open(h('h2', {}, heading), h('p', {}, intro), form);
}

export function supplierForm(refresh: () => Promise<void>, real: boolean, existing?: SupplierRow, suggestedName = '') {
  const name = field('Name, as it appears on their bills', { required: true, maxlength: 64, value: existing?.name ?? suggestedName });
  const payTo = field('Stellar address', { required: true, value: existing?.payTo }, `Get this from the supplier by phone or in person. Don’t copy it from a bill.${real ? ' It must be their own wallet. An exchange’s deposit address needs a memo, which the vault can’t send, so the money could be lost.' : ''}`);
  openForm(
    existing ? 'Change supplier' : 'Add a supplier',
    'This needs approval on your offline phone.',
    [name.row, payTo.row],
    'Continue to approval',
    () => {
      const details = { name: name.input.value, payTo: payTo.input.value };
      return approveOnPhone(
        existing
          ? { kind: 'updateSupplier', supplierId: existing.id, ...details }
          : { kind: 'addSupplier', ...details },
        refresh,
      );
    },
  );
}

export function limitsForm(vault: VaultView, refresh: () => Promise<void>) {
  const one = field('Most for one payment (USDC)', { required: true, inputmode: 'decimal', value: formatAmount(BigInt(vault.perPayment)) });
  const day = field('Most for one day (USDC)', { required: true, inputmode: 'decimal', value: formatAmount(BigInt(vault.perDay)) });
  openForm('Change limits', 'This needs approval on your offline phone.', [one.row, day.row], 'Continue to approval', () =>
    approveOnPhone({ kind: 'setLimits', perPayment: one.input.value, perDay: day.input.value }, refresh),
  );
}

/** Real USDC comes from the person's own wallet. */
export function depositInfo(vault: VaultView) {
  open(
    h('h2', {}, 'Send USDC to the vault'),
    h('p', {}, 'Use a wallet that can pay Stellar contract addresses, which start with C. Most exchanges can’t. Send a small amount first, and check that it arrives here.'),
    h('p', { class: 'mono' }, vault.address),
    h('p', {}, 'Before you send, check that your phone shows the same vault address. It does so once it has approved something for this vault.'),
    h('p', {}, 'USDC leaves the vault only as a payment to an approved supplier. To take it back, add your own wallet as a supplier.'),
  );
}

export function fundForm(vault: VaultView, refresh: () => Promise<void>) {
  const amount = field('Amount (USDC)', { required: true, inputmode: 'decimal', value: '50' });
  openForm(
    'Add test USDC',
    'Buys Circle’s test-network USDC with free test money and puts it in the vault. You can also send it to the vault address yourself.',
    [h('p', { class: 'mono' }, vault.address), amount.row],
    'Add USDC',
    async () => {
      await api.fund(amount.input.value);
      await refresh();
      dialog.close();
    },
  );
}

export function correctForm(bill: Bill, refresh: () => Promise<void>) {
  const read: BillFields = bill.fields ?? { supplier: '', invoice: '', amount: '', currency: 'USDC' };
  const supplier = field('Supplier', { required: true, value: read.supplier });
  const invoice = field('Invoice number', { required: true, value: read.invoice });
  const amount = field('Total to pay', { required: true, value: read.amount });
  const currency = field('Currency', { required: true, value: read.currency });
  openForm(
    'Correct the details',
    'Type what the bill says. The supplier, address and limit checks still apply.',
    [supplier.row, invoice.row, amount.row, currency.row],
    'Check again',
    async () => {
      await api.recheck(bill.id, {
        supplier: supplier.input.value,
        invoice: invoice.input.value,
        amount: amount.input.value,
        currency: currency.input.value,
      });
      await refresh();
      dialog.close();
    },
  );
}
