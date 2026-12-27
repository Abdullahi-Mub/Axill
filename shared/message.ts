/**
 * The bytes the offline phone signs. The vault rebuilds the same bytes from its
 * own storage (contracts/vault/src/message.rs), so what the phone displays from
 * here is exactly what the vault will act on. Keep the two files in step.
 */

/** ML-DSA context string, so a signature made for another app is useless here. */
export const CONTEXT = new TextEncoder().encode('countersign/v1');

export interface Supplier {
  name: string;
  payTo: string;
}

export type Action =
  | ({ kind: 'pay'; id: bigint; expiresAt: bigint; supplierId: number; amount: bigint; invoice: string } & Supplier)
  | ({ kind: 'addSupplier'; nonce: bigint } & Supplier)
  | ({ kind: 'updateSupplier'; nonce: bigint; supplierId: number } & Supplier)
  | ({ kind: 'removeSupplier'; nonce: bigint; supplierId: number } & Supplier)
  | { kind: 'setLimits'; nonce: bigint; perPayment: bigint; perDay: bigint };

export interface Request {
  networkId: Uint8Array;
  vault: string;
  action: Action;
}

const KINDS = ['pay', 'addSupplier', 'updateSupplier', 'removeSupplier', 'setLimits'] as const;

export function encodeRequest({ networkId, vault, action }: Request): Uint8Array<ArrayBuffer> {
  const out = new Writer();
  out.u8(KINDS.indexOf(action.kind) + 1);
  out.raw(networkId);
  out.text(vault);
  switch (action.kind) {
    case 'pay':
      out.int(action.id, 8);
      out.int(action.expiresAt, 8);
      out.int(BigInt(action.supplierId), 4);
      out.text(action.name);
      out.text(action.payTo);
      out.int(action.amount, 16);
      out.text(action.invoice);
      break;
    case 'addSupplier':
      out.int(action.nonce, 8);
      out.text(action.name);
      out.text(action.payTo);
      break;
    case 'updateSupplier':
    case 'removeSupplier':
      out.int(action.nonce, 8);
      out.int(BigInt(action.supplierId), 4);
      out.text(action.name);
      out.text(action.payTo);
      break;
    case 'setLimits':
      out.int(action.nonce, 8);
      out.int(action.perPayment, 16);
      out.int(action.perDay, 16);
      break;
  }
  return out.finish();
}

/** Throws on anything that is not a complete, exact request. */
export function decodeRequest(bytes: Uint8Array): Request {
  const input = new Reader(bytes);
  const kind = KINDS[input.u8() - 1];
  if (!kind) throw new Error('Unknown kind of request');
  const networkId = input.raw(32);
  const vault = input.text();
  const action = readAction(kind, input);
  input.end();
  return { networkId, vault, action };
}

function readAction(kind: Action['kind'], input: Reader): Action {
  switch (kind) {
    case 'pay':
      return {
        kind,
        id: input.int(8),
        expiresAt: input.int(8),
        supplierId: Number(input.int(4)),
        name: input.text(),
        payTo: input.text(),
        amount: input.int(16),
        invoice: input.text(),
      };
    case 'addSupplier':
      return { kind, nonce: input.int(8), name: input.text(), payTo: input.text() };
    case 'updateSupplier':
    case 'removeSupplier':
      return {
        kind,
        nonce: input.int(8),
        supplierId: Number(input.int(4)),
        name: input.text(),
        payTo: input.text(),
      };
    case 'setLimits':
      return { kind, nonce: input.int(8), perPayment: input.int(16), perDay: input.int(16) };
  }
}

class Writer {
  #bytes: number[] = [];

  u8(value: number) {
    this.#bytes.push(value);
  }

  raw(value: Uint8Array) {
    this.#bytes.push(...value);
  }

  /** Big-endian. Amounts are never negative here. */
  int(value: bigint, size: number) {
    for (let i = size - 1; i >= 0; i--) this.u8(Number((value >> BigInt(i * 8)) & 0xffn));
  }

  text(value: string) {
    const bytes = new TextEncoder().encode(value);
    this.int(BigInt(bytes.length), 4);
    this.raw(bytes);
  }

  finish() {
    return Uint8Array.from(this.#bytes);
  }
}

class Reader {
  #bytes: Uint8Array;
  #at = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  raw(size: number): Uint8Array {
    const part = this.#bytes.slice(this.#at, this.#at + size);
    if (part.length !== size) throw new Error('The request is cut short');
    this.#at += size;
    return part;
  }

  u8(): number {
    return this.raw(1)[0]!;
  }

  int(size: number): bigint {
    return this.raw(size).reduce((total, byte) => (total << 8n) | BigInt(byte), 0n);
  }

  text(): string {
    const bytes = this.raw(Number(this.int(4)));
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Invisible or direction-changing characters could make a name read as another.
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) {
      throw new Error('The request contains hidden characters');
    }
    return value;
  }

  end() {
    if (this.#at !== this.#bytes.length) throw new Error('The request has extra data');
  }
}
