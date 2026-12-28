import './page.ts';
import './landing.css';
import { sha256 } from '@noble/hashes/sha2.js';
import { formatAmount } from '../shared/amount.ts';
import { toHex } from '../shared/bytes.ts';
import { publicKeyFrom, sign, signatureFits } from '../shared/key.ts';
import { encodeRequest, type Action } from '../shared/message.ts';
import { h } from '../shared/ui/dom.ts';
import { CutNote, weaveFrom } from './engraving.ts';
import { animate, code, ease, hero, journey, reveal } from './story.ts';

document.documentElement.classList.add('moving');
hero();
journey();
reveal();

type Payment = Extract<Action, { kind: 'pay' }>;

const VAULT = 'CDJME4VNBL7EFEDQ2L53FRXSBVIVGYL2BTTFVAQBM5ACH3PSH4HTUCZL';
const honest: Payment = {
  kind: 'pay',
  id: 1n,
  expiresAt: BigInt(Math.floor(Date.now() / 1000) + 7 * 86_400),
  supplierId: 1,
  name: 'Brightpath Design',
  payTo: 'GAUNDI4UIR6PEPKGR2SRA2Z5APEXPEYIJ73BG7GEUUJVS6DB4ZNGKIZA',
  amount: 45_000_000n,
  invoice: 'BD-2041',
};
const thief = { supplierId: 2, name: 'Brightpath Billing', payTo: 'GCT3RGBZ7TOPKPIIQQECAFYSSSBBTMPLDL2IQHWEZZWLORGOTGFIOI77' };

/** What the vault really has lined up, while the phone is shown the honest payment. */
const scenes: { label: string; record: Payment }[] = [
  { label: 'Leave it alone', record: honest },
  { label: 'Raise the amount', record: { ...honest, amount: 9_000_000_000n } },
  { label: 'Swap the supplier', record: { ...honest, ...thief } },
];

const networkId = new Uint8Array(32);
const seed = crypto.getRandomValues(new Uint8Array(32));
const phoneKey = publicKeyFrom(seed);
const bytes = (action: Payment) => encodeRequest({ networkId, vault: VAULT, action });

const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
code(find('code-out') as unknown as HTMLCanvasElement, 'request', bytes(honest));
code(find('code-back') as unknown as HTMLCanvasElement, 'signature', sign(seed, bytes(honest)));

const approve = find<HTMLButtonElement>('approve');
const verdict = find('verdict');
const seal = find('seal');
const root = find('match');
const note = new CutNote(root);
let scene = scenes[1]!;
/** Counts up whenever something changes, so an animation in progress knows to stop. */
let round = 0;

const digest = (action: Payment) => sha256(bytes(action));
const facts = (action: Payment) => [
  h('div', { class: action.name !== honest.name && 'differs' }, h('dt', {}, 'Pay'), h('dd', {}, action.name)),
  h('div', { class: action.amount !== honest.amount && 'differs' }, h('dt', {}, 'Amount'), h('dd', {}, `${formatAmount(action.amount)} USDC`)),
  h('div', {}, h('dt', {}, 'Pattern from'), h('dd', { class: 'hex' }, toHex(digest(action).slice(0, 4)))),
];

function place(apart: number) {
  const slip = apart * 0.12;
  note.apart(apart);
  note.set([
    { weave: weaveFrom(digest(honest)), slip: 0 },
    { weave: weaveFrom(digest(scene.record)), slip },
  ]);
}

function reset() {
  round++;
  find('signed').replaceChildren(...facts(honest));
  find('record').replaceChildren(...facts(scene.record));
  root.className = 'cut match';
  seal.textContent = '';
  approve.disabled = false;
  approve.textContent = 'Sign on the phone';
  verdict.replaceChildren(h('p', {}, 'The phone shows 4.50 USDC to Brightpath Design. Sign it, and see whether the vault agrees.'));
  place(1);
}

approve.onclick = async () => {
  const mine = ++round;
  approve.disabled = true;
  const signature = sign(seed, bytes(honest));
  const fits = signatureFits(phoneKey, bytes(scene.record), signature);
  await animate(900, (at) => mine === round && place(1 - ease(at)));
  if (mine !== round) return;
  root.classList.add(fits ? 'paid' : 'refused');
  seal.textContent = fits ? 'Paid' : 'Refused';
  verdict.replaceChildren(
    h('p', {}, fits ? 'The two halves are one note. The signature fits the vault’s own record, so it pays.' : 'The halves don’t join. You signed one thing and the vault has another on record, so no money moves.'),
    h('p', { class: 'hex' }, `ML-DSA-44 signature ${toHex(signature.slice(0, 10))}… ${signature.length.toLocaleString('en')} bytes`),
  );
  approve.disabled = false;
  approve.textContent = 'Start again';
  approve.onclick = again;
  if (!fits) await animate(700, (at) => mine === round && place(ease(at) * 0.35));
};
const signIt = approve.onclick;
function again() {
  approve.onclick = signIt;
  reset();
}

find('scenes').append(
  ...scenes.map((option) =>
    h(
      'label',
      {},
      h('input', {
        type: 'radio',
        name: 'scene',
        checked: option === scene,
        onchange: () => {
          scene = option;
          again();
        },
      }),
      option.label,
    ),
  ),
);
reset();
