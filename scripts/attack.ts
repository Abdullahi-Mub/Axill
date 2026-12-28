/**
 * Sets up a real vault on the test network, then tries to rob it in every way a
 * hacked computer could. Each attempt must be refused and move no money.
 */
import './test-network-only.ts';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Address, nativeToScVal } from '@stellar/stellar-sdk';
import { publicKeyFrom, sign } from '../shared/key.ts';
import { decodeRequest, encodeRequest, type Action } from '../shared/message.ts';

process.env.AXILL_DATA = mkdtempSync(join(tmpdir(), 'axill-attack-'));
const chain = await import('../server/chain.ts');

const USDC = 10_000_000n;
const phone = crypto.getRandomValues(new Uint8Array(32));
const otherPhone = crypto.getRandomValues(new Uint8Array(32));
/** Contract addresses, because they can hold USDC without any setting up. */
const thief = chain.usdc;

const vault = await chain.createVault(publicKeyFrom(phone), 2n * USDC, 3n * USDC);
await chain.addTestUsdc(vault, 5n * USDC);
console.log(`Vault ${vault} holds 5 USDC. Limits: 2 per payment, 3 per day.\n`);

const nonce = async () => (await chain.overview(vault)).nonce;
const request = (action: Action, forVault = vault) =>
  encodeRequest({ networkId: chain.networkId, vault: forVault, action });

// A second vault stands in for an honest supplier, since a contract can hold USDC.
const supplier = await chain.createVault(publicKeyFrom(otherPhone), USDC, USDC);
const add = { kind: 'addSupplier', nonce: await nonce(), name: 'Honest Supplier', payTo: supplier } as const;
await chain.addSupplier(vault, add.name, add.payTo, sign(phone, request(add)));

const first = await chain.stage(vault, 1, 2n * USDC, 'A-1');
const message = await chain.payMessage(vault, first.id);
const { action } = decodeRequest(message);
assert(action.kind === 'pay');
assert.deepEqual(request(action), message, 'desk and vault must write the same bytes');

let attempts = 0;
async function refused(what: string, attempt: () => Promise<unknown>) {
  const before = await chain.balance(vault);
  let reason = '';
  try {
    await attempt();
  } catch (error) {
    reason = (error as Error).message.split('\n')[0]!.slice(0, 110);
  }
  assert(reason, `NOT REFUSED: ${what}`);
  // Only the vault's own refusals count, not a network hiccup.
  assert.match(reason, /vault|limit|invoice|supplier|payment|address|failed on Stellar|Error\((Auth|Contract|Crypto|Context)/i, `${what}: ${reason}`);
  assert.equal(await chain.balance(vault), before, `Money moved: ${what}`);
  attempts++;
  console.log(`✓ Refused: ${what}\n    ${reason}`);
}

const pay = (signature: Uint8Array, id = first.id) => chain.pay(vault, id, signature);

await refused('paying with no real approval', () => pay(new Uint8Array(2420)));
await refused('an approval from a different phone', () => pay(sign(otherPhone, message)));
await refused('an approval for a smaller amount', () => pay(sign(phone, request({ ...action, amount: USDC }))));
await refused('an approval shown under another name', () => pay(sign(phone, request({ ...action, name: 'Someone Else' }))));
await refused('an approval made for another vault', () => pay(sign(phone, request(action, supplier))));
await refused('the computer taking the USDC itself', () =>
  chain.invoke(
    chain.usdc,
    'transfer',
    new Address(vault).toScVal(),
    new Address(supplier).toScVal(),
    nativeToScVal(USDC, { type: 'i128' }),
  ),
);
await refused('adding a fake supplier without the phone', async () => {
  const fake = { kind: 'addSupplier', nonce: await nonce(), name: 'Fake', payTo: thief } as const;
  return chain.addSupplier(vault, fake.name, fake.payTo, sign(otherPhone, request(fake)));
});
await refused('replaying the approval that added a supplier', () =>
  chain.updateSupplier(vault, 1, add.name, thief, sign(phone, request(add))),
);
await refused('raising the limits without the phone', async () =>
  chain.setLimits(vault, 100n * USDC, 100n * USDC, sign(otherPhone, request({ kind: 'setLimits', nonce: await nonce(), perPayment: 100n * USDC, perDay: 100n * USDC }))),
);
await refused('a payment over the limit', () => chain.stage(vault, 1, 2n * USDC + 1n, 'A-2'));
await refused('a payment to someone not on the list', () => chain.stage(vault, 2, USDC, 'A-3'));
await refused('the same invoice written differently', () => chain.stage(vault, 1, USDC, 'a/1'));

const tx = await pay(sign(phone, message));
assert.equal(await chain.balance(vault), 3n * USDC);
assert.equal(await chain.balance(supplier), 2n * USDC);
console.log(`\n✓ The genuine approval pays 2 USDC: ${tx}\n`);

await refused('using the same approval twice', () => pay(sign(phone, message)));
await refused('billing a paid invoice again', () => chain.stage(vault, 1, USDC, 'A-1'));
const second = await chain.stage(vault, 1, 2n * USDC, 'B-1');
const secondMessage = await chain.payMessage(vault, second.id);
await refused('going over the daily limit, even with approval', () => pay(sign(phone, secondMessage), second.id));
await refused('listing one address under a second name', async () => {
  const twin = { kind: 'addSupplier', nonce: await nonce(), name: 'Twin', payTo: supplier } as const;
  return chain.addSupplier(vault, twin.name, twin.payTo, sign(phone, request(twin)));
});
await chain.cancel(vault, second.id);
await refused('approving a cancelled payment', () => pay(sign(phone, secondMessage), second.id));

console.log(`\nAll ${attempts} attacks were refused.`);
