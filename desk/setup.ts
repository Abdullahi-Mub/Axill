import { formatAmount } from '../shared/amount.ts';
import type { State } from '../shared/api.ts';
import { NETWORKS } from '../shared/networks.ts';
import { toBase64 } from '../shared/bytes.ts';
import { PUBLIC_KEY_LENGTH, fingerprint } from '../shared/key.ts';
import { addressText, field, h } from '../shared/ui/dom.ts';
import { qrScanner } from '../shared/ui/qr.ts';
import { api } from './api.ts';

/** Uploading the vault to mainnet cost about 24 XLM in December 2026. The rest is for later fees. */
const MIN_XLM = 40;

/** First run: meet the phone, then create the vault that obeys it. */
export function setup(app: HTMLElement, { network, fees }: State, refresh: () => Promise<void>) {
  const cap = network.real ? NETWORKS.mainnet.cap : null;
  if (fees && Number(fees.xlm ?? 0) < MIN_XLM) {
    const check = h('button', { type: 'button', onclick: () => location.reload() }, 'I’ve sent it. Check again');
    app.replaceChildren(
      h(
        'section',
        { class: 'setup' },
        h('h1', {}, 'This computer needs XLM for fees'),
        h('p', { class: 'lead' }, `You are setting up a vault for real money. Putting it on Stellar costs a fee, paid in XLM. Send at least ${MIN_XLM} XLM to this computer’s account.`),
        addressText(fees.address),
        h('p', {}, `It has ${fees.xlm ?? '0'} XLM. What isn’t used stays for later fees.`),
        check,
      ),
    );
    return;
  }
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
    const one = field('Most for one payment (USDC)', { required: true, inputmode: 'decimal', value: formatAmount(cap?.perPayment ?? 5_000_000_000n) });
    const day = field('Most for one day (USDC)', { required: true, inputmode: 'decimal', value: formatAmount(cap?.perDay ?? 20_000_000_000n) });
    const error = h('p', { class: 'error', role: 'alert' });
    const button = h('button', {}, 'Create the vault');
    const warnings = network.real
      ? [
          'I understand that this is real money, and that the vault has not been audited. A mistake in it could lose everything I put in.',
          'My phone’s key was made in airplane mode. It is not a practice key, and its 24 words are on paper.',
          `I will keep a private backup of ${network.backup}. Without it, the money can’t be moved.`,
        ].map((text) => h('label', { class: 'agree' }, h('input', { type: 'checkbox', required: true }), h('span', {}, text)))
      : [];
    const form = h('form', {}, one.row, day.row, ...warnings, error, button);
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
