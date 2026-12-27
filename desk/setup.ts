import { formatAmount } from '../shared/amount.ts';
import { toBase64 } from '../shared/bytes.ts';
import { PUBLIC_KEY_LENGTH, fingerprint } from '../shared/key.ts';
import { field, h } from '../shared/ui/dom.ts';
import { qrScanner } from '../shared/ui/qr.ts';
import { api } from './api.ts';

/** First run: meet the phone, then create the vault that obeys it. */
export function setup(app: HTMLElement, refresh: () => Promise<void>) {
  const scanner = qrScanner('key', (key) => {
    if (key.length === PUBLIC_KEY_LENGTH) limits(key);
  });
  app.replaceChildren(
    h(
      'section',
      { class: 'setup' },
      h('h1', {}, 'Bills in. Payments out. Nothing moves until your phone says so.'),
      h('p', { class: 'lead' }, 'Open the approval app on a spare phone, switch it to airplane mode and create a key. Then hold its code up to this camera.'),
      scanner.element,
    ),
  );

  function limits(key: Uint8Array) {
    const one = field('Most for one payment (USDC)', { required: true, inputmode: 'decimal', value: formatAmount(5_000_000_000n) });
    const day = field('Most for one day (USDC)', { required: true, inputmode: 'decimal', value: formatAmount(20_000_000_000n) });
    const error = h('p', { class: 'error', role: 'alert' });
    const button = h('button', {}, 'Create the vault');
    const form = h('form', {}, one.row, day.row, error, button);
    form.onsubmit = async (event) => {
      event.preventDefault();
      button.disabled = true;
      button.textContent = 'Creating it on Stellar…';
      try {
        await api.createVault(toBase64(key), one.input.value, day.input.value);
        await refresh();
      } catch (problem) {
        error.textContent = (problem as Error).message;
        button.disabled = false;
        button.textContent = 'Create the vault';
      }
    };
    app.replaceChildren(
      h(
        'section',
        { class: 'setup' },
        h('h1', {}, 'Does your phone show this code?'),
        h('p', { class: 'fingerprint' }, fingerprint(key)),
        h('p', {}, 'If it matches, choose the vault’s limits. The vault enforces them itself, and changing them later needs your phone.'),
        form,
      ),
    );
  }
}
