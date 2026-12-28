import '@fontsource-variable/host-grotesk/index.css';
import '@fontsource/spline-sans-mono/latin-400.css';
import '../shared/ui/base.css';
import './phone.css';
import { formatAmount } from '../shared/amount.ts';
import { fromBase64 } from '../shared/bytes.ts';
import { fingerprint } from '../shared/key.ts';
import { decodeRequest, type Action, type Request } from '../shared/message.ts';
import { networkOf, overCap, type Network } from '../shared/networks.ts';
import { cheque } from '../shared/ui/cheque.ts';
import { addressText, field, h } from '../shared/ui/dom.ts';
import { qrPlayer, qrScanner } from '../shared/ui/qr.ts';
import * as keys from './vault-key.ts';

const MIN_PASSCODE = 8;

const app = document.querySelector<HTMLElement>('#app')!;
const bar = document.querySelector<HTMLElement>('#bar')!;
let key = keys.savedKey();
let cleanUp: (() => void) | undefined;

function show(...children: (Node | null)[]) {
  cleanUp?.();
  cleanUp = undefined;
  app.replaceChildren(...children.filter((child) => child !== null));
  scrollTo(0, 0);
  app.querySelector<HTMLElement>('h1')?.focus();
}

const title = (text: string) => h('h1', { tabindex: '-1' }, text);
const text = (value: string) => h('p', {}, value);

function button(label: string, onclick: () => void, kind = '') {
  return h('button', { type: 'button', class: kind, onclick }, label);
}

function drawBar() {
  const online = navigator.onLine;
  bar.className = online ? 'online' : 'offline';
  bar.replaceChildren(
    h('strong', {}, online ? 'Online' : 'Offline'),
    h(
      'span',
      {},
      key?.practice
        ? 'Practice key. Not for real use.'
        : online
          ? 'Turn on airplane mode, and turn off Wi-Fi and Bluetooth.'
          : 'This phone has no connection.',
    ),
  );
}

/** Runs a screen now, and again when the connection changes. */
function onConnectionChange(render: () => void) {
  addEventListener('online', render);
  addEventListener('offline', render);
  cleanUp = () => {
    removeEventListener('online', render);
    removeEventListener('offline', render);
  };
}

// ---- Making the key --------------------------------------------------------

function welcome() {
  const online = navigator.onLine;
  const create = button('Create the key', () => showWords(keys.newSeed(), false));
  const restore = button('Restore from 24 words', restoreWords, 'plain');
  create.disabled = restore.disabled = online;
  show(
    title('This phone will sign your payments'),
    h(
      'ol',
      { class: 'steps' },
      h('li', {}, 'Add this page to your home screen, and open it from there.'),
      h('li', {}, 'Turn on airplane mode. Check that Wi-Fi and Bluetooth are off too.'),
      h('li', {}, 'Create the key. From then on, keep this phone offline.'),
    ),
    create,
    restore,
    online
      ? h(
          'section',
          { class: 'aside' },
          text('Just trying it out? A practice key works while online, on the test network.'),
          button('Use a practice key', () => showWords(keys.newSeed(), true), 'quiet'),
        )
      : null,
  );
  onConnectionChange(welcome);
}

function showWords(seed: Uint8Array, practice: boolean) {
  const words = keys.seedToWords(seed);
  show(
    title('Write these 24 words on paper'),
    text('If this phone is lost or broken, they are the only way to reach the money in your vault. Anyone who has them can approve payments. Don’t take a photo.'),
    h('ol', { class: 'words' }, ...words.map((word) => h('li', {}, word))),
    button('I’ve written them down', () => (practice ? choosePasscode(seed, true) : confirmWords(seed, words))),
  );
}

function confirmWords(seed: Uint8Array, words: string[]) {
  const picks = [...words.keys()].sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a - b);
  const fields = picks.map((at) => field(`Word ${at + 1}`, { autocapitalize: 'none', required: true }));
  const error = h('p', { class: 'error', role: 'alert' });
  const form = h('form', {}, ...fields.map(({ row }) => row), error, h('button', {}, 'Continue'));
  form.onsubmit = (event) => {
    event.preventDefault();
    const right = picks.every((at, i) => fields[i]!.input.value.trim().toLowerCase() === words[at]);
    if (right) choosePasscode(seed, false);
    else error.textContent = 'That doesn’t match. Check your paper and try again.';
  };
  show(title('Check your paper'), form, button('See the words again', () => showWords(seed, false), 'quiet'));
}

function restoreWords() {
  const input = h('textarea', { rows: 5, autocapitalize: 'none', 'aria-label': 'Your 24 words' });
  const error = h('p', { class: 'error', role: 'alert' });
  show(
    title('Type your 24 words'),
    input,
    error,
    button('Continue', () => {
      try {
        choosePasscode(keys.wordsToSeed(input.value), false);
      } catch {
        error.textContent = 'Those words don’t work together. Check the spelling and the order.';
      }
    }),
    button('Back', home, 'plain'),
  );
}

function choosePasscode(seed: Uint8Array, practice: boolean) {
  const first = field('Passcode', { type: 'password', required: true, minlength: MIN_PASSCODE }, `At least ${MIN_PASSCODE} characters. You’ll type it for every approval.`);
  const second = field('Same passcode again', { type: 'password', required: true });
  const error = h('p', { class: 'error', role: 'alert' });
  const save = h('button', {}, 'Save the key');
  const form = h('form', {}, first.row, second.row, error, save);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (first.input.value !== second.input.value) {
      error.textContent = 'The two passcodes are different.';
      return;
    }
    if (navigator.onLine && !practice) {
      error.textContent = 'This phone went online. Turn on airplane mode, then save the key.';
      return;
    }
    save.disabled = true;
    key = await keys.saveKey(seed, first.input.value, practice);
    seed.fill(0);
    drawBar();
    showPublicKey();
  };
  show(title('Choose a passcode'), form);
}

function showPublicKey() {
  const publicKey = fromBase64(key!.publicKey);
  const player = qrPlayer('key', publicKey);
  show(
    title('Show this to your computer'),
    text('It tells the vault which phone to obey. It can’t be used to approve anything.'),
    player.element,
    h('p', { class: 'fingerprint' }, 'Phone code', h('strong', {}, fingerprint(publicKey))),
    text('Your computer should show the same phone code.'),
    button('Done', home),
  );
  cleanUp = player.stop;
}

// ---- Approving -------------------------------------------------------------

function home() {
  if (!key) return welcome();
  show(
    title('Ready to approve'),
    text('Press Approve on your computer, then scan the code it shows.'),
    button('Scan a request', scan),
    button('Show my key to a computer', showPublicKey, 'plain'),
    key.vault ? h('p', { class: 'vault' }, 'Approves for vault ', addressText(key.vault)) : null,
    h('details', { class: 'erase' }, h('summary', {}, 'Erase this phone'), text('Without your 24 words, the money in the vault can never be moved again.'), button('Erase the key', () => {
      keys.eraseKey();
      key = null;
      drawBar();
      home();
    }, 'danger')),
  );
}

function scan() {
  const scanner = qrScanner('request', (bytes) => {
    try {
      review(bytes, readRequest(bytes));
    } catch (error) {
      refuse((error as Error).message);
    }
  });
  show(title('Scan the code on your computer'), scanner.element, button('Cancel', home, 'plain'));
  cleanUp = scanner.stop;
}

function readRequest(bytes: Uint8Array): Request {
  const request = decodeRequest(bytes);
  const network = networkOf(request.networkId);
  if (!network) throw new Error('This request is for a network this app doesn’t support.');
  if (network.real && key!.practice) throw new Error('This request moves real money. A practice key can’t approve it.');
  const { action } = request;
  const tooMuch =
    action.kind === 'pay' ? overCap(network, action.amount, 0n)
    : action.kind === 'setLimits' ? overCap(network, action.perPayment, action.perDay)
    : null;
  if (tooMuch) throw new Error(tooMuch);
  if (key!.vault && key!.vault !== request.vault) {
    throw new Error('This request is for a different vault. This phone only approves for the vault it first approved for.');
  }
  return request;
}

function refuse(reason: string) {
  show(title('This can’t be approved'), h('p', { class: 'error' }, reason), button('Back', home));
}

function review(bytes: Uint8Array, request: Request) {
  if (navigator.onLine && !key!.practice) {
    show(
      title('This phone is online'),
      text('Turn on airplane mode, and turn off Wi-Fi and Bluetooth. Then you can approve.'),
      button('Cancel', home, 'plain'),
    );
    onConnectionChange(() => review(bytes, request));
    return;
  }

  const passcode = field('Passcode', { type: 'password', required: true });
  const error = h('p', { class: 'error', role: 'alert' });
  const approve = h('button', { class: 'approve' }, 'Approve');
  const form = h('form', {}, passcode.row, error, approve, button('Don’t approve', home, 'plain'));
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (navigator.onLine && !key!.practice) return review(bytes, request);
    approve.disabled = true;
    approve.textContent = 'Signing…';
    try {
      const signature = await keys.signWith(key!, passcode.input.value, bytes);
      if (!key!.vault) key = keys.tieToVault(key!, request.vault);
      showSignature(signature);
    } catch {
      error.textContent = 'That passcode is wrong.';
      approve.disabled = false;
      approve.textContent = 'Approve';
    }
  };
  const network = networkOf(request.networkId)!;
  show(
    h('p', { class: network.real ? 'network real' : 'network' }, network.real ? 'Real money' : 'Test network. Not real money.'),
    ...describe(request.action, network),
    h('p', { class: 'vault' }, 'From vault ', addressText(request.vault)),
    key!.vault ? null : h('p', { class: 'aside' }, 'This is your first approval. From now on this phone will only approve for this vault, so check the address matches your computer.'),
    form,
  );
}

function describe(action: Action, network: Network): (Node | null)[] {
  const memo = network.real ? text('It must be the supplier’s own wallet, not an exchange’s deposit address. The vault can’t send the memo an exchange needs.') : null;
  switch (action.kind) {
    case 'pay':
      return [
        title('Pay this?'),
        cheque({ ...action, number: action.id.toString() }),
        text(`Approve before ${new Date(Number(action.expiresAt) * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Is this who you mean to pay, and the right amount?`),
      ];
    case 'addSupplier':
      return [title('Add this supplier?'), supplier(action), text('Your vault will be able to pay this address. Confirm it with the supplier by phone or in person, not from a bill.'), memo];
    case 'updateSupplier':
      return [title(`Change supplier ${action.supplierId} to this?`), supplier(action), text('Changed payment details are a common trick. Confirm this with the supplier by phone or in person.'), memo];
    case 'removeSupplier':
      return [title('Remove this supplier?'), supplier(action), text('Your vault will stop paying them.')];
    case 'setLimits':
      return [
        title('Change the vault’s limits?'),
        h('dl', { class: 'limits' },
          h('dt', {}, 'For one payment'), h('dd', {}, `${formatAmount(action.perPayment)} USDC`),
          h('dt', {}, 'For one day'), h('dd', {}, `${formatAmount(action.perDay)} USDC`)),
      ];
  }
}

const supplier = ({ name, payTo }: { name: string; payTo: string }) =>
  h('div', { class: 'supplier' }, h('strong', {}, name), addressText(payTo));

function showSignature(signature: Uint8Array) {
  const player = qrPlayer('signature', signature);
  show(
    title('Approved. Show this to your computer'),
    text('Hold the phone up to the computer’s camera until its bar fills.'),
    player.element,
    button('Done', home),
  );
  cleanUp = player.stop;
}

addEventListener('online', drawBar);
addEventListener('offline', drawBar);
drawBar();
home();

if ('serviceWorker' in navigator) void navigator.serviceWorker.register('sw.js');
