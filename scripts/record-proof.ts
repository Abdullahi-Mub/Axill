/**
 * Copies a paid bill's approval from the test network into site/proof.json, so
 * the website can check the real signature in the visitor's browser.
 *
 *   node scripts/record-proof.ts <vault> <payment id> <transaction hash>
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { rpc } from '@stellar/stellar-sdk';
import { toBase64 } from '../shared/bytes.ts';
import { signatureFits } from '../shared/key.ts';
import { encodeRequest } from '../shared/message.ts';

process.env.AXILL_DATA ??= '/tmp/axill-proof';
const { networkId, overview, payment, suppliers } = await import('../server/chain.ts');
const { NETWORK } = await import('../server/config.ts');

const [vault, id, transaction] = process.argv.slice(2);
assert(vault && id && transaction, 'Give the vault, the payment id and the transaction hash');

const found = await new rpc.Server(NETWORK.rpc).getTransaction(transaction);
assert(found.status === rpc.Api.GetTransactionStatus.SUCCESS, 'Stellar no longer has this transaction to read');
const written = JSON.stringify(found.envelopeXdr, (_, value) => (typeof value === 'bigint' ? String(value) : value));
const signature = Buffer.from(/"bytes":"([0-9a-f]+)"/.exec(written)?.[1] ?? '', 'hex');

// The vault only writes out the message of a waiting payment, so rebuild it the way the vault does.
const { supplierId, amount, invoice, expiresAt } = await payment(vault, BigInt(id));
const { name, payTo } = (await suppliers(vault)).find((row) => row.id === supplierId)!;
const action = { kind: 'pay', id: BigInt(id), expiresAt: BigInt(expiresAt), supplierId, name, payTo, amount, invoice } as const;
const message = encodeRequest({ networkId, vault, action });
const publicKey = Uint8Array.from((await overview(vault)).approver);
assert(signatureFits(publicKey, message, signature), 'The signature does not fit');

const proof = {
  transaction,
  paidAt: new Date(found.createdAt * 1000).toISOString(),
  message: toBase64(message),
  publicKey: toBase64(publicKey),
  signature: toBase64(signature),
};
writeFileSync(new URL('../site/proof.json', import.meta.url), `${JSON.stringify(proof, null, 2)}\n`);
console.log('The signature fits.', action);
