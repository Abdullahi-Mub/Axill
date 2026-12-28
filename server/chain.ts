import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { toDecimalString } from '../shared/amount.ts';
import type { SupplierRow } from '../shared/api.ts';
import { NETWORK, PATHS, USDC } from './config.ts';
import { UserError } from './errors.ts';
import { read, writePrivate } from './store.ts';

const server = new rpc.Server(NETWORK.rpc);
const horizon = new Horizon.Server(NETWORK.horizon);
export const usdc = USDC.contractId(NETWORK.passphrase);

export const networkId = Uint8Array.from(hash(new TextEncoder().encode(NETWORK.passphrase)));

/**
 * The online computer's own key. It pays network fees and may line up or cancel
 * payments. The vault gives it no way to move money.
 */
const operator = loadOperator();

export interface Overview {
  approver: Uint8Array;
  perPayment: bigint;
  perDay: bigint;
  spentToday: bigint;
  nonce: bigint;
}

export interface Payment {
  supplierId: number;
  amount: bigint;
  invoice: string;
  expiresAt: number;
  status: 'staged' | 'paid' | 'cancelled';
}

/** The vault's refusals, in the order of `Error` in contracts/vault/src/types.rs. */
const REFUSALS = [
  'The daily limit must be at least as large as the limit for one payment.',
  'The supplier name must be 1 to 64 characters long.',
  'The vault cannot use this invoice number.',
  'The amount must be more than zero.',
  'The vault does not know this supplier.',
  'This supplier has been removed from the vault.',
  'This invoice number has already been used for this supplier.',
  'This is more than the vault allows for one payment.',
  'This would go over the vault’s limit for today.',
  'The vault does not know this payment.',
  'This payment is no longer waiting for approval.',
  'The approval window for this payment has passed. Cancel it and check the bill again.',
  'This address already belongs to another supplier in the vault.',
];

// ---- Reading the vault ----------------------------------------------------

export async function overview(vault: string): Promise<Overview> {
  const raw = await view(vault, 'overview');
  return {
    approver: Uint8Array.from(raw.approver),
    perPayment: raw.limits.per_payment,
    perDay: raw.limits.per_day,
    spentToday: raw.spent_today,
    nonce: raw.nonce,
  };
}

export async function suppliers(vault: string): Promise<Omit<SupplierRow, 'approvedAt'>[]> {
  const PAGE = 50;
  const all: Omit<SupplierRow, 'approvedAt'>[] = [];
  for (;;) {
    const page = await view(vault, 'suppliers', u32(all.length + 1), u32(PAGE));
    for (const row of page) {
      all.push({ id: all.length + 1, name: row.name, payTo: row.pay_to, active: row.active });
    }
    if (page.length < PAGE) return all;
  }
}

export async function payment(vault: string, id: bigint): Promise<Payment> {
  const raw = await view(vault, 'payment', u64(id));
  return {
    supplierId: raw.supplier_id,
    amount: raw.amount,
    invoice: raw.invoice,
    expiresAt: Number(raw.expires_at),
    status: (['staged', 'paid', 'cancelled'] as const)[raw.status as 0 | 1 | 2],
  };
}

export async function invoicePayment(vault: string, supplierId: number, invoice: string): Promise<bigint | null> {
  return (await view(vault, 'invoice_payment', u32(supplierId), text(invoice))) ?? null;
}

export async function payMessage(vault: string, id: bigint): Promise<Uint8Array> {
  return Uint8Array.from(await view(vault, 'pay_message', u64(id)));
}

export async function balance(vault: string): Promise<bigint> {
  return view(usdc, 'balance', address(vault));
}

// ---- What the operator may do ---------------------------------------------

export async function stage(vault: string, supplierId: number, amount: bigint, invoice: string) {
  const done = await invoke(vault, 'stage', u32(supplierId), i128(amount), text(invoice));
  return { id: done.value as bigint, tx: done.tx };
}

export async function cancel(vault: string, id: bigint): Promise<string> {
  return (await invoke(vault, 'cancel', u64(id))).tx;
}

// ---- Delivering the phone's approval --------------------------------------

export async function pay(vault: string, id: bigint, signature: Uint8Array): Promise<string> {
  return (await invoke(vault, 'pay', u64(id), bytes(signature))).tx;
}

export async function addSupplier(vault: string, name: string, payTo: string, signature: Uint8Array) {
  return (await invoke(vault, 'add_supplier', text(name), address(payTo), bytes(signature))).tx;
}

export async function updateSupplier(
  vault: string,
  id: number,
  name: string,
  payTo: string,
  signature: Uint8Array,
) {
  return (
    await invoke(vault, 'update_supplier', u32(id), text(name), address(payTo), bytes(signature))
  ).tx;
}

export async function removeSupplier(vault: string, id: number, signature: Uint8Array) {
  return (await invoke(vault, 'remove_supplier', u32(id), bytes(signature))).tx;
}

export async function setLimits(vault: string, perPayment: bigint, perDay: bigint, signature: Uint8Array) {
  return (await invoke(vault, 'set_limits', limits(perPayment, perDay), bytes(signature))).tx;
}

// ---- Setting up -----------------------------------------------------------

/** ML-DSA checks came to contracts in this protocol (CAP-87). */
const FIRST_PROTOCOL = 30;

/** Throws unless the server we talk to is on the right network and can run the vault. */
export async function checkNetwork() {
  const { passphrase, protocolVersion } = await patiently(() => server.getNetwork());
  if (passphrase !== NETWORK.passphrase) {
    throw new UserError(`The Stellar server at ${new URL(NETWORK.rpc).host} is for a different network.`);
  }
  if (Number(protocolVersion) < FIRST_PROTOCOL) {
    throw new UserError(`This Stellar network runs protocol ${protocolVersion}. The vault needs ${FIRST_PROTOCOL} or newer.`);
  }
}

/** The desk's own account, which pays Stellar's fees. Its XLM is null until it exists. */
export async function feeAccount(): Promise<{ address: string; xlm: string | null }> {
  const address = operator.publicKey();
  try {
    const { balances } = await horizon.loadAccount(address);
    return { address, xlm: balances.find((line) => line.asset_type === 'native')?.balance ?? '0' };
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 404) return { address, xlm: null };
    throw error;
  }
}

/** Puts a new vault on Stellar, tied to the phone's public key for good. */
export async function createVault(approver: Uint8Array, perPayment: bigint, perDay: bigint): Promise<string> {
  await checkNetwork();
  await ensureFunded();
  const wasm = readFileSync(PATHS.wasm);
  await submit(Operation.uploadContractWasm({ wasm }));
  const { value } = await submit(
    Operation.createCustomContract({
      address: Address.fromString(operator.publicKey()),
      wasmHash: hash(wasm),
      constructorArgs: [
        address(operator.publicKey()),
        address(usdc),
        bytes(approver),
        limits(perPayment, perDay),
      ],
    }),
  );
  return value as string;
}

/** Buys testnet USDC with free testnet XLM and puts it in the vault. */
export async function addTestUsdc(vault: string, amount: bigint): Promise<string> {
  if (NETWORK.real) throw new UserError('Test USDC exists only on the test network.');
  await ensureFunded();
  const wanted = toDecimalString(amount);
  const { records } = await horizon
    .strictReceivePaths([Asset.native()], USDC, wanted)
    .call()
    .catch(() => ({ records: [] }));
  const route = records.sort((a, b) => Number(a.source_amount) - Number(b.source_amount))[0];
  if (!route) {
    throw new UserError(
      'The test network’s exchange has no USDC to sell right now. Send some to the vault address from faucet.circle.com instead.',
    );
  }
  await submit(Operation.changeTrust({ asset: USDC }));
  await submit(
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: (Number(route.source_amount) * 1.05).toFixed(7),
      destination: operator.publicKey(),
      destAsset: USDC,
      destAmount: wanted,
      path: route.path.map((hop) =>
        hop.asset_type === 'native' ? Asset.native() : new Asset(hop.asset_code, hop.asset_issuer),
      ),
    }),
  );
  return (await invoke(usdc, 'transfer', address(operator.publicKey()), address(vault), i128(amount))).tx;
}

export function isPayable(value: string): boolean {
  return StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value);
}

/** An ordinary Stellar account must opt in to USDC before it can be paid. */
export async function canReceiveUsdc(payTo: string): Promise<boolean> {
  if (StrKey.isValidContract(payTo)) return true;
  try {
    const account = await horizon.loadAccount(payTo);
    return account.balances.some(
      (line) =>
        line.asset_type === 'credit_alphanum4' &&
        line.asset_code === USDC.getCode() &&
        line.asset_issuer === USDC.getIssuer(),
    );
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 404) return false;
    throw error;
  }
}

// ---- Plumbing -------------------------------------------------------------

/** Contract values come back untyped; the readers above give them their shape. */
type Decoded = any;

async function view(contract: string, method: string, ...args: xdr.ScVal[]): Promise<Decoded> {
  const tx = new TransactionBuilder(new Account(operator.publicKey(), '0'), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(60)
    .build();
  const result = await patiently(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(result)) throw refusal(result.error);
  return result.result ? scValToNative(result.result.retval) : undefined;
}

/** Calls a contract as the operator. */
export function invoke(contract: string, method: string, ...args: xdr.ScVal[]) {
  return submit(new Contract(contract).call(method, ...args));
}

/** One at a time: each transaction uses the account's next sequence number. */
let last: Promise<unknown> = Promise.resolve();
function submit(operation: xdr.Operation): Promise<{ tx: string; value: Decoded }> {
  const next = last.then(() => submitNow(operation));
  last = next.catch(() => {});
  return next;
}

async function submitNow(operation: xdr.Operation): Promise<{ tx: string; value: Decoded }> {
  const account = await patiently(() => server.getAccount(operator.publicKey()));
  const draft = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: NETWORK.passphrase,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();

  const tx = isContractCall(draft) ? await prepare(draft) : draft;
  tx.sign(operator);

  // Sending the same signed transaction twice is harmless: it can only run once.
  const sent = await patiently(async () => {
    const answer = await server.sendTransaction(tx);
    if (answer.status === 'TRY_AGAIN_LATER') throw BUSY;
    return answer;
  });
  if (/insufficientbalance/i.test(JSON.stringify(sent.errorResult ?? ''))) throw new UserError(needsXlm());
  if (sent.status !== 'PENDING' && sent.status !== 'DUPLICATE') {
    throw new Error(`Stellar did not accept the transaction: ${JSON.stringify(sent)}`);
  }
  const result = await patiently(() => server.pollTransaction(sent.hash, { attempts: 45 }));
  if (result.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    throw new UserError('Stellar has not confirmed this yet. Wait a minute, then refresh before trying again.');
  }
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`Transaction ${sent.hash} failed on Stellar.`);
  }
  return { tx: sent.hash, value: result.returnValue ? scValToNative(result.returnValue) : undefined };
}

const BUSY = { code: -32004 };

/** Public Stellar servers are often busy for a moment. Waits and asks again. */
async function patiently<T>(ask: () => Promise<T>): Promise<T> {
  for (const wait of [500, 1500, 4000]) {
    try {
      return await ask();
    } catch (error) {
      const { code, message = '' } = error as { code?: unknown; message?: string };
      if (code !== BUSY.code && !/fetch failed|network|timeout|50[234]|429/i.test(message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  try {
    return await ask();
  } catch (error) {
    if ((error as { code?: unknown }).code !== BUSY.code) throw error;
    throw new UserError('Stellar is busy. Try again in a minute.');
  }
}

function isContractCall(tx: ReturnType<TransactionBuilder['build']>): boolean {
  return ['invokeHostFunction', 'extendFootprintTtl', 'restoreFootprint'].includes(tx.operations[0]!.type);
}

async function prepare(tx: ReturnType<TransactionBuilder['build']>) {
  const simulation = await patiently(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(simulation)) throw refusal(simulation.error);
  return rpc.assembleTransaction(tx, simulation).build();
}

function refusal(error: string): Error {
  const code = /Error\(Contract, #(\d+)\)/.exec(error)?.[1];
  const known = code && REFUSALS[Number(code) - 1];
  if (known) return new UserError(known);
  if (/Error\(Crypto,/.test(error)) {
    return new UserError('The vault refused: the phone’s approval does not fit this exact request.');
  }
  return new Error(error);
}

async function ensureFunded() {
  try {
    await patiently(() => server.getAccount(operator.publicKey()));
  } catch (error) {
    if (!/not found/i.test((error as Error).message)) throw error;
    if (NETWORK.real) throw new UserError(needsXlm());
    await server.fundAddress(operator.publicKey());
  }
}

const needsXlm = () => `This computer’s Stellar account needs more XLM to pay the network’s fees. Send some to ${operator.publicKey()}.`;

function loadOperator(): Keypair {
  const path = join(PATHS.data, 'operator.json');
  const saved = read<{ secret: string }>(path);
  if (saved) return Keypair.fromSecret(saved.secret);
  const fresh = Keypair.random();
  writePrivate(path, JSON.stringify({ secret: fresh.secret() }));
  return fresh;
}

const u32 = (value: number) => nativeToScVal(value, { type: 'u32' });
const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' });
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
const text = (value: string) => nativeToScVal(value, { type: 'string' });
const bytes = (value: Uint8Array) => nativeToScVal(value, { type: 'bytes' });
const address = (value: string) => new Address(value).toScVal();

function limits(perPayment: bigint, perDay: bigint): xdr.ScVal {
  return nativeToScVal(
    { per_day: perDay, per_payment: perPayment },
    { type: { per_day: ['symbol', 'i128'], per_payment: ['symbol', 'i128'] } },
  );
}
