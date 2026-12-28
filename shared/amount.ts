/** USDC on Stellar has 7 decimals. Amounts are held as whole units in a bigint. */
export const DECIMALS = 7;
const ONE = 10n ** BigInt(DECIMALS);

/** 12500000n -> "1.25", always with at least two decimals. */
export function formatAmount(units: bigint): string {
  const sign = units < 0n ? '-' : '';
  const abs = units < 0n ? -units : units;
  const whole = (abs / ONE).toString().replace(/\B(?=(\d{3})+$)/g, ',');
  const fraction = (abs % ONE).toString().padStart(DECIMALS, '0').replace(/0+$/, '');
  return `${sign}${whole}.${fraction.padEnd(2, '0')}`;
}

/** 12500000n -> "1.2500000", the form Stellar's classic operations expect. */
export function toDecimalString(units: bigint): string {
  return `${units / ONE}.${(units % ONE).toString().padStart(DECIMALS, '0')}`;
}

/**
 * Reads an amount as printed on a bill. Returns null when it is unclear, for
 * example "1.250", which is a thousand in some countries and one in others.
 */
export function parseAmount(printed: string): bigint | null {
  const text = printed.replace(/[^\d.,]/g, '').replace(/[.,]+$/, '');
  const split = separate(text);
  if (!split) return null;
  const [whole, fraction] = split;
  if (fraction.length > DECIMALS) return null;
  return BigInt(whole) * ONE + BigInt(fraction.padEnd(DECIMALS, '0'));
}

function separate(text: string): [whole: string, fraction: string] | null {
  if (/^\d+$/.test(text)) return [text, ''];
  // 1,250.75 and 1,250
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) return cut(text.replaceAll(',', ''), '.');
  // 1.250,75 and 1.250.000
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(text) || /^\d{1,3}(\.\d{3}){2,}$/.test(text)) {
    return cut(text.replaceAll('.', ''), ',');
  }
  // 12,50
  if (/^\d+,\d{1,2}$/.test(text)) return cut(text, ',');
  // 12.5, 12.50, 0.125, 1250.1234567
  if (/^\d+\.\d+$/.test(text)) {
    const unclear = /^[1-9]\d{0,2}\.\d{3}$/.test(text);
    return unclear ? null : cut(text, '.');
  }
  return null;
}

function cut(text: string, point: string): [string, string] {
  const [whole = '0', fraction = ''] = text.split(point);
  return [whole, fraction];
}
