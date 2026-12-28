import './page.ts';
import { formatAmount } from '../shared/amount.ts';
import { toHex } from '../shared/bytes.ts';
import { publicKeyFrom, sign, signatureFits } from '../shared/key.ts';
import { encodeRequest, type Action } from '../shared/message.ts';
import { cheque } from '../shared/ui/cheque.ts';
import { h } from '../shared/ui/dom.ts';

type Payment = Extract<Action, { kind: 'pay' }>;

const VAULT = 'CDX4GVO3AOG4K4E4WTES7Q7VQKFF3SDWUMTVCKUY6EA73BYNZNPPDX5T';
const honest: Payment = {
  kind: 'pay',
  id: 1n,
  expiresAt: BigInt(Math.floor(Date.now() / 1000) + 7 * 86_400),
  supplierId: 1,
  name: 'Brightpath Design Ltd',
  payTo: 'GDAUMMCSBN7HLJQSS5UI4THN62CXXM5UGYRZGMWNXYPAFGGXUWLQTGZY',
  amount: 45_000_000n,
  invoice: 'BD-2041',
};
const okafor = { supplierId: 2, name: 'Okafor Editing', payTo: 'GDTEUOS5PCFPU2OVUO7ZDEL4E4KCEARVVROHBJVH2Q47VWLD4FJ5JSYF' };

/** What the phone is shown, and what the vault really has lined up. */
const scenes: { label: string; shown: Payment; record: Payment }[] = [
  { label: 'The true payment', shown: honest, record: honest },
  { label: 'A smaller amount', shown: honest, record: { ...honest, amount: 9_000_000_000n } },
  { label: 'A different supplier', shown: honest, record: { ...honest, ...okafor } },
];

const networkId = new Uint8Array(32);
const seed = crypto.getRandomValues(new Uint8Array(32));
const phoneKey = publicKeyFrom(seed);
const bytes = (action: Payment) => encodeRequest({ networkId, vault: VAULT, action });

const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const approve = find<HTMLButtonElement>('approve');
let scene = scenes[1]!;

function draw(signed: boolean) {
  const { shown, record } = scene;
  find('shown').replaceChildren(h('p', { class: 'ask' }, 'Pay this?'), cheque({ ...shown, number: String(shown.id), signed }));
  const row = (label: string, value: string, differs: boolean) =>
    h('div', { class: differs && 'differs' }, h('dt', {}, label), h('dd', {}, value));
  find('record').replaceChildren(
    row('Pay', record.name, record.name !== shown.name),
    row('Amount', `${formatAmount(record.amount)} USDC`, record.amount !== shown.amount),
    row('Invoice', record.invoice, false),
  );
  approve.hidden = signed;
  if (!signed) find('verdict').replaceChildren(h('p', {}, 'Waiting for the phone’s signature.'));
}

approve.onclick = () => {
  const signature = sign(seed, bytes(scene.shown));
  const fits = signatureFits(phoneKey, bytes(scene.record), signature);
  draw(true);
  find('verdict').replaceChildren(
    h('p', { class: fits ? 'paid' : 'refused' }, fits ? 'Paid' : 'Refused'),
    h('p', {}, fits ? 'The signature fits the vault’s own record of this payment.' : 'You signed for something other than what the vault has on record. No money moves.'),
    h('p', { class: 'hex' }, `Signature ${toHex(signature.slice(0, 12))}… ${signature.length.toLocaleString('en')} bytes`),
  );
};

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
          draw(false);
        },
      }),
      option.label,
    ),
  ),
);
draw(false);
