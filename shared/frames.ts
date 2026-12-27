/**
 * Moves bytes from one screen to another camera. Anything longer than one QR
 * code is cut into frames that play in a loop; the scanner collects them in any
 * order.
 *
 * Frame: CS1 . type . number . count . checksum of the whole . base64 part
 */
import { fromBase64, toBase64 } from './bytes.ts';

export type FrameType = 'key' | 'request' | 'signature';

const CODES: Record<FrameType, string> = { key: 'K', request: 'R', signature: 'S' };
const PART = 360;
const MAX_FRAMES = 64;

export function toFrames(type: FrameType, bytes: Uint8Array): string[] {
  const body = toBase64(bytes);
  const count = Math.ceil(body.length / PART);
  const sum = checksum(bytes);
  return Array.from({ length: count }, (_, i) =>
    ['CS1', CODES[type], i + 1, count, sum, body.slice(i * PART, (i + 1) * PART)].join('.'),
  );
}

export class FrameCollector {
  #type: FrameType;
  #sum = '';
  #parts: (string | undefined)[] = [];

  constructor(type: FrameType) {
    this.#type = type;
  }

  get progress(): number {
    if (this.#parts.length === 0) return 0;
    return this.#parts.filter((part) => part !== undefined).length / this.#parts.length;
  }

  /** Returns the bytes once the last missing frame arrives. Ignores other codes. */
  add(frame: string): Uint8Array<ArrayBuffer> | null {
    const match = /^CS1\.([KRS])\.(\d+)\.(\d+)\.([0-9a-f]{8})\.([A-Za-z0-9+/=]+)$/.exec(frame.trim());
    if (!match) return null;
    const [, code, number, total, sum, part] = match as unknown as string[];
    const index = Number(number) - 1;
    const count = Number(total);
    if (code !== CODES[this.#type] || count > MAX_FRAMES || index < 0 || index >= count) return null;

    if (sum !== this.#sum || count !== this.#parts.length) {
      this.#sum = sum!;
      this.#parts = Array.from({ length: count });
    }
    this.#parts[index] = part;
    if (this.#parts.includes(undefined)) return null;

    try {
      const bytes = fromBase64(this.#parts.join(''));
      if (checksum(bytes) === this.#sum) return bytes;
    } catch {
      // Falls through: a misread frame, so start again.
    }
    this.#parts = [];
    return null;
  }

  /** For the copy-and-paste route: all frames, separated by whitespace. */
  addAll(text: string): Uint8Array<ArrayBuffer> | null {
    for (const frame of text.split(/\s+/)) {
      const bytes = this.add(frame);
      if (bytes) return bytes;
    }
    return null;
  }
}

/** CRC-32. Catches misreads; it is not a security check. */
function checksum(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}
