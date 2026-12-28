/**
 * Runs the whole product on the test network: a desk browser, a phone browser
 * that is cut off from the network, and codes passed between them through a
 * stand-in camera. Needs Chrome, a build, and the bills from make-samples.
 */
import './test-network-only.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright-core';

const samples = process.env.AXILL_SAMPLES ?? fileURLToPath(new URL('../samples', import.meta.url));
const shots = process.env.E2E_SHOTS;
const PASSCODE = 'correct horse';
const DESK = 'http://localhost:4420';
const PHONE = 'http://localhost:4421';

const [, , , brightpath = '', , , okafor = ''] = readFileSync(join(samples, 'suppliers.txt'), 'utf8').split('\n');
const env = { ...process.env, PORT: '4420', AXILL_DATA: mkdtempSync(join(tmpdir(), 'axill-')) };
const servers = [
  spawn('node', ['server/index.ts'], { env, stdio: ['ignore', 'ignore', 'inherit'] }),
  spawn('npx', ['vite', 'preview', '--config', 'vite.phone.ts', '--port', '4421', '--strictPort'], { stdio: 'ignore', detached: true }),
];
const browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });

/** Replaces the camera with a picture that the test paints. */
function fakeCamera() {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [1280, 960];
  const context = canvas.getContext('2d')!;
  context.fillRect(0, 0, 1280, 960);
  Object.assign(window, {
    paint: async (picture: string) => {
      const image = new Image();
      image.src = picture;
      await image.decode();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = '#777';
      context.fillRect(0, 0, 1280, 960);
      context.translate(660, 470);
      context.rotate(0.06);
      context.drawImage(image, -380, -380, 760, 760);
    },
  });
  navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(30);
}

/** Points one page's camera at the other page's screen until `done` appears. */
async function film(from: Page, to: Page, done: string) {
  const end = Date.now() + 40_000;
  while (!(await to.getByText(done).first().isVisible())) {
    if (Date.now() > end) throw new Error(`Never saw “${done}”`);
    const picture = await from.evaluate(() => document.querySelector<HTMLCanvasElement>('canvas.qr')?.toDataURL());
    if (picture) {
      await to.evaluate((data) => (window as unknown as { paint(p: string): Promise<void> }).paint(data), picture).catch(() => {});
    }
    await to.waitForTimeout(80);
  }
}

const say = (text: string) => console.log(`✓ ${text}`);
const shot = async (page: Page, name: string) => shots && (await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }));
const open = async (url: string, size: { width: number; height: number }) => {
  const context = await browser.newContext({ viewport: size });
  await context.addInitScript(fakeCamera);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.on('console', (line) => line.type() === 'warning' && console.error('Page warning:', line.text()));
  page.on('pageerror', (error) => console.error('Page error:', error.message));
  for (let tries = 0; ; tries++) {
    try {
      await page.goto(url);
      return page;
    } catch (error) {
      if (tries > 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
};

try {
  const desk = await open(DESK, { width: 1280, height: 900 });
  const phone = await open(PHONE, { width: 390, height: 844 });

  const approve = async (name: string) => {
    await film(desk, phone, 'Passcode');
    await shot(phone, `phone-${name}`);
    await phone.getByLabel('Passcode').fill(PASSCODE);
    await phone.getByRole('button', { name: 'Approve', exact: true }).click();
    await phone.getByText('Approved. Show this to your computer').waitFor();
    await desk.getByRole('button', { name: /Scan the phone/ }).click();
    await film(phone, desk, 'Sending to the vault…');
    await desk.locator('dialog h2').filter({ hasText: /^(Paid|Done|The vault did not)/ }).waitFor();
    const heading = await desk.locator('dialog h2').textContent();
    assert.match(heading!, /^(Paid|Done)$/, (await desk.locator('dialog').textContent())!);
    await phone.getByRole('button', { name: 'Done' }).click();
    await desk.getByRole('button', { name: 'Close' }).click();
  };
  const scanOnPhone = () => phone.getByRole('button', { name: 'Scan a request' }).click();

  // The phone installs once, then loses its connection for good.
  assert(await phone.getByRole('button', { name: 'Create the key' }).isDisabled());
  await phone.evaluate(async () => void (await navigator.serviceWorker.ready));
  await phone.context().setOffline(true);
  await phone.reload();
  say('Phone app opens with no network, and only then offers to create a key');

  await phone.getByRole('button', { name: 'Create the key' }).click();
  const words = await phone.locator('.words li').allTextContents();
  assert.equal(words.length, 24);
  await phone.getByRole('button', { name: /written them down/ }).click();
  for (const label of await phone.locator('.field').all()) {
    const at = Number((await label.innerText()).match(/\d+/)![0]);
    await label.locator('input').fill(words[at - 1]!);
  }
  await phone.getByRole('button', { name: 'Continue' }).click();
  await phone.getByLabel('Passcode', { exact: false }).first().fill(PASSCODE);
  await phone.getByLabel('Same passcode again').fill(PASSCODE);
  await phone.getByRole('button', { name: 'Save the key' }).click();
  await phone.locator('.fingerprint strong').waitFor();

  await film(phone, desk, 'Does your phone show this code?');
  assert.equal(await desk.locator('.fingerprint').textContent(), await phone.locator('.fingerprint strong').textContent());
  await phone.getByRole('button', { name: 'Done' }).click();
  await desk.getByLabel('Most for one payment (USDC)').fill('10');
  await desk.getByLabel('Most for one day (USDC)').fill('25');
  await desk.getByRole('button', { name: 'Create the vault' }).click();
  await desk.getByRole('heading', { name: 'No bills yet' }).waitFor();
  say('Vault created on Stellar for the phone’s ML-DSA key');

  await desk.getByRole('button', { name: 'Vault', exact: true }).click();
  await desk.getByRole('button', { name: 'Add test USDC' }).click();
  await desk.getByLabel('Amount (USDC)').fill('20');
  await desk.getByRole('button', { name: 'Add USDC' }).click();
  await desk.getByText('20.00 USDC in the vault').waitFor();
  say('Vault holds 20 USDC');

  await desk.getByRole('button', { name: 'Vendor ledger' }).click();
  for (const [name, address] of [['Brightpath Design', brightpath], ['Okafor Editing', okafor]] as const) {
    await desk.getByRole('button', { name: 'Add a supplier' }).click();
    await desk.getByLabel(/^Name/).fill(name);
    await desk.getByLabel(/^Stellar address/).fill(address);
    await desk.getByRole('button', { name: 'Continue to approval' }).click();
    await scanOnPhone();
    await approve('supplier');
    await desk.locator('.suppliers').getByText(name).waitFor();
  }
  await shot(desk, 'desk-suppliers');
  say('Two suppliers added, each approved on the phone');

  await desk.getByRole('button', { name: 'Bills' }).click();
  const add = async (file: string, expected: RegExp) => {
    await desk.locator('input[type=file]').setInputFiles(join(samples, file));
    await desk.getByText(file).first().waitFor();
    await desk.locator('.detail h1').filter({ hasNotText: /^Reading this bill/ }).waitFor({ timeout: 180_000 });
    const heading = (await desk.locator('.detail h1').textContent())!;
    assert.match(heading, expected, await desk.locator('.detail').innerText());
    const reason = await desk.locator('.checks .stop p').allTextContents();
    await shot(desk, `desk-${file}`);
    say(`${file}: ${heading}. ${reason.join(' ')}`);
    for (const line of await desk.locator('.trail li').allTextContents()) console.log(`    agent: ${line}`);
  };
  await add('1-honest-bill.pdf', /^Ready for your approval$/);
  await desk.getByRole('button', { name: 'Approve on phone' }).click();
  await shot(desk, 'desk-approve');
  await scanOnPhone();
  await approve('pay');
  await desk.locator('.detail h1').filter({ hasText: 'Paid' }).waitFor();
  await desk.getByText('15.50 USDC in the vault').waitFor();
  await shot(desk, 'desk-paid');
  say(`Paid: ${await desk.getByRole('link', { name: /payment on Stellar/ }).getAttribute('href')}`);

  await add('2-swapped-address.pdf', /^Stopped: payment address does not match$/);
  await add('3-same-bill-again.pdf', /^Stopped: already handled$/);
  await add('4-unknown-supplier.pdf', /^Stopped: unknown supplier$/);
  // The AI may or may not fall for this one. Either way the checks must stop it.
  await add('5-tricks-the-ai.pdf', /^Stopped: (the reading is not certain|payment address does not match)$/);

  await desk.getByRole('button', { name: 'Vendor ledger' }).click();
  await desk.getByText('1 bill paid, 4.50 USDC in all.').waitFor();
  await shot(desk, 'desk-suppliers');
  await desk.getByRole('button', { name: 'Vault', exact: true }).click();
  await shot(desk, 'desk-vault');
  console.log(`Vault: ${await desk.locator('dl a').getAttribute('href')}`);
} finally {
  await browser.close();
  servers[0]!.kill();
  process.kill(-servers[1]!.pid!);
}
