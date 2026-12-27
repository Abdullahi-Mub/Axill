import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { UserError } from './errors.ts';

const require = createRequire(import.meta.url);
const MAX_PAGES = 10;

export interface DocumentText {
  text: string;
  /** Read from a picture, so single characters may be wrong. */
  scanned: boolean;
}

/** Works from the file's own first bytes, not from what its name claims. */
export function mediaTypeOf(file: Uint8Array): string {
  const starts = (...bytes: number[]) => bytes.every((byte, i) => file[i] === byte);
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(file);
    if (!text.includes('\0')) return 'text/plain';
  } catch {
    // Not text either.
  }
  throw new UserError('This file type can’t be read. Use a PDF, a PNG or JPEG picture, or plain text.');
}

export async function readDocument(file: Uint8Array, mediaType: string): Promise<DocumentText> {
  let result: DocumentText;
  if (mediaType === 'application/pdf') result = await readPdf(file);
  else if (mediaType === 'text/plain') result = { text: new TextDecoder().decode(file), scanned: false };
  else result = { text: await readPicture(Buffer.from(file)), scanned: true };

  if (!result.text.trim()) throw new UserError('No words could be found in this file.');
  return result;
}

async function readPdf(file: Uint8Array): Promise<DocumentText> {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const assets = dirname(require.resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data: Uint8Array.from(file),
    standardFontDataUrl: join(assets, 'standard_fonts/'),
    cMapUrl: join(assets, 'cmaps/'),
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES) {
      throw new UserError(`This PDF has ${pdf.numPages} pages. Bills of up to ${MAX_PAGES} pages can be read.`);
    }
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)));

    const texts: string[] = [];
    for (const page of pages) texts.push(toLines((await page.getTextContent()).items as TextItem[]));
    const text = texts.join('\n\n');
    if (text.trim()) return { text, scanned: false };

    // A PDF with no text is a scan: draw each page and read the picture.
    const { createCanvas } = await import('@napi-rs/canvas');
    const pictures: string[] = [];
    for (const page of pages) {
      const viewport = page.getViewport({ scale: 2 });
      const canvas = createCanvas(viewport.width, viewport.height);
      await page.render({ canvas: canvas as never, viewport }).promise;
      pictures.push(await readPicture(canvas.toBuffer('image/png')));
    }
    return { text: pictures.join('\n\n'), scanned: true };
  } catch (error) {
    if (error instanceof UserError) throw error;
    if ((error as Error).name === 'PasswordException') {
      throw new UserError('This PDF is locked with a password.');
    }
    if ((error as Error).name === 'InvalidPDFException') {
      throw new UserError('This PDF is damaged and can’t be opened.');
    }
    throw error;
  } finally {
    await task.destroy();
  }
}

interface TextItem {
  str: string;
  transform: number[];
}

/** Puts pieces that sit on the same line of the page back on one line of text. */
function toLines(items: TextItem[]): string {
  const rows: { y: number; cells: { x: number; text: string }[] }[] = [];
  for (const { str, transform } of items) {
    if (!str?.trim()) continue;
    const [x, y] = [transform[4]!, transform[5]!];
    let row = rows.find((candidate) => Math.abs(candidate.y - y) < 3);
    if (!row) rows.push((row = { y, cells: [] }));
    row.cells.push({ x, text: str.trim() });
  }
  return rows
    .sort((a, b) => b.y - a.y)
    .map((row) => row.cells.sort((a, b) => a.x - b.x).map((cell) => cell.text).join('  '))
    .join('\n');
}

async function readPicture(picture: Buffer): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const { langPath, gzip } = require('@tesseract.js-data/eng') as { langPath: string; gzip: boolean };
  const worker = await createWorker('eng', 1, { langPath, gzip, cacheMethod: 'none' });
  try {
    return (await worker.recognize(picture)).data.text;
  } finally {
    await worker.terminate();
  }
}
