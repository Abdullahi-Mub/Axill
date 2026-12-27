/** Downloads the local AI once and checks it is the exact file this app was built for. */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MODEL } from '../server/config.ts';

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

if (existsSync(MODEL.path) && (await sha256(MODEL.path)) === MODEL.sha256) {
  console.log(`${MODEL.name} is already here.`);
} else {
  mkdirSync(dirname(MODEL.path), { recursive: true });
  const response = await fetch(MODEL.url);
  if (!response.ok || !response.body) throw new Error(`Download failed: ${response.status}`);
  const total = Number(response.headers.get('content-length'));
  let done = 0;
  let shown = -1;
  const progress = new Transform({
    transform(chunk: Buffer, _, next) {
      done += chunk.length;
      const percent = Math.floor((done / total) * 100);
      if (percent !== shown) process.stdout.write(`\rDownloading ${MODEL.name}: ${(shown = percent)}%`);
      next(null, chunk);
    },
  });
  const partial = `${MODEL.path}.part`;
  await pipeline(Readable.fromWeb(response.body as never), progress, createWriteStream(partial));
  if ((await sha256(partial)) !== MODEL.sha256) throw new Error('The download is damaged. Run this again.');
  renameSync(partial, MODEL.path);
  console.log('\nSaved.');
}
