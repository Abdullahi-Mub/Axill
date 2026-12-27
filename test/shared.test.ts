import { randomBytes } from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import jsqr from 'jsqr';
import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount } from '../shared/amount.ts';
import { FrameCollector, toFrames } from '../shared/frames.ts';
import { publicKeyFrom, sign, signatureFits } from '../shared/key.ts';
import { decodeRequest, encodeRequest, type Action } from '../shared/message.ts';

describe('amounts', () => {
  it.each([
    ['1250', 12_500_000_000n],
    ['$1,250.75', 12_507_500_000n],
    ['1.250,75', 12_507_500_000n],
    ['12,50', 125_000_000n],
    ['0.125', 1_250_000n],
    ['22.00', 220_000_000n],
  ])('reads %s', (text, units) => expect(parseAmount(text)).toBe(units));

  it.each(['1.250', '', 'free', '1,2,3', '1.2.3', '0.12345678'])('will not guess at "%s"', (text) =>
    expect(parseAmount(text)).toBeNull(),
  );

  it('prints them back', () => {
    expect(formatAmount(12_507_500_000n)).toBe('1,250.75');
    expect(formatAmount(1n)).toBe('0.0000001');
  });
});

describe('requests', () => {
  const supplier = { name: 'Àdùkẹ́ & Sons', payTo: 'G'.padEnd(56, 'A') };
  const wrap = (action: Action) => ({ networkId: new Uint8Array(32).fill(3), vault: 'C'.padEnd(56, 'B'), action });

  it.each<Action>([
    { kind: 'pay', id: 7n, expiresAt: 1_800_000_000n, supplierId: 2, amount: 45_000_000n, invoice: 'A-1', ...supplier },
    { kind: 'addSupplier', nonce: 0n, ...supplier },
    { kind: 'updateSupplier', nonce: 1n, supplierId: 2, ...supplier },
    { kind: 'removeSupplier', nonce: 2n, supplierId: 2, ...supplier },
    { kind: 'setLimits', nonce: 3n, perPayment: 5n, perDay: 2n ** 90n },
  ])('$kind survives the trip', (action) => {
    expect(decodeRequest(encodeRequest(wrap(action)))).toEqual(wrap(action));
  });

  it('refuses incomplete, padded or disguised requests', () => {
    const bytes = encodeRequest(wrap({ kind: 'addSupplier', nonce: 0n, ...supplier }));
    expect(() => decodeRequest(bytes.slice(0, -1))).toThrow('cut short');
    expect(() => decodeRequest(Uint8Array.from([...bytes, 0]))).toThrow('extra data');
    const hidden = wrap({ kind: 'addSupplier', nonce: 0n, name: 'Acme\u202e', payTo: 'x' });
    expect(() => decodeRequest(encodeRequest(hidden))).toThrow('hidden characters');
  });
});

describe('codes between screens', () => {
  it('collects frames in any order, ignoring strays', () => {
    const bytes = Uint8Array.from(randomBytes(2420));
    const frames = toFrames('signature', bytes);
    const collector = new FrameCollector('signature');
    expect(collector.add('https://example.com')).toBeNull();
    expect(collector.add(toFrames('key', bytes)[0]!)).toBeNull();
    const last = frames.reverse().map((frame) => collector.add(frame)).at(-1);
    expect(last).toEqual(bytes);
  });

  it('starts again when a different code appears', () => {
    const [a, b] = [randomBytes(900), randomBytes(900)].map((bytes) => Uint8Array.from(bytes));
    const collector = new FrameCollector('signature');
    collector.add(toFrames('signature', a!)[0]!);
    expect(collector.addAll(toFrames('signature', b!).join('\n'))).toEqual(b);
  });

  it('can be read back by the scanner from a drawn code', async () => {
    const frame = toFrames('signature', Uint8Array.from(randomBytes(2420)))[0]!;
    const picture = await loadImage(await QRCode.toBuffer(frame, { errorCorrectionLevel: 'L', margin: 3, scale: 6 }));
    const context = createCanvas(picture.width, picture.height).getContext('2d');
    context.drawImage(picture, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, picture.width, picture.height);
    expect(jsqr.default(data, width, height)?.data).toBe(frame);
  });
});

it('signs in a way only the right key and message fit', () => {
  const [seed, other] = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
  const message = new TextEncoder().encode('pay');
  const signature = sign(seed, message);
  expect(signatureFits(publicKeyFrom(seed), message, signature)).toBe(true);
  expect(signatureFits(publicKeyFrom(other), message, signature)).toBe(false);
  expect(signatureFits(publicKeyFrom(seed), new TextEncoder().encode('pax'), signature)).toBe(false);
});
