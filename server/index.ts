import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { parseAmount } from '../shared/amount.ts';
import type { ActionInput, BillFields, State } from '../shared/api.ts';
import { fingerprint } from '../shared/key.ts';
import * as agent from './agent.ts';
import { deliver, prepareRequest, readLimits, readPublicKey } from './approvals.ts';
import * as chain from './chain.ts';
import { NETWORK, PATHS, PORT } from './config.ts';
import { UserError, explain } from './errors.ts';
import * as ledger from './ledger.ts';
import { billFile, data, save } from './store.ts';

const MAX_UPLOAD = 15 * 1024 * 1024;
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];

type Handler = (request: IncomingMessage, id: string) => Promise<unknown>;

const routes: Record<string, Handler> = {
  'GET /api/state': () => state(),

  'POST /api/vault': async (request) => {
    if (data.vault) throw new UserError('This computer already has a vault.');
    const body = await json<{ key: string; perPayment: string; perDay: string }>(request);
    data.vault = await chain.createVault(readPublicKey(body.key), ...readLimits(body.perPayment, body.perDay));
    save();
  },

  'POST /api/fund': async (request) => {
    const amount = parseAmount((await json<{ amount: string }>(request)).amount);
    if (!amount) throw new UserError('Enter an amount, for example 50.');
    return { tx: await chain.addTestUsdc(agent.requireVault(), amount) };
  },

  'POST /api/bills': async (request) => {
    const name = decodeURIComponent(String(request.headers['x-file-name'] ?? 'bill'));
    return { id: agent.addBill(name, await body(request, MAX_UPLOAD)).id };
  },
  'GET /api/bills/:id/file': async (_, id) => {
    const bill = agent.findBill(id);
    return new FileReply(await readFile(billFile(bill.id)), bill.mediaType);
  },
  'POST /api/bills/:id/recheck': async (request, id) => {
    agent.recheck(id, (await json<{ fields?: BillFields }>(request)).fields);
  },
  'POST /api/bills/:id/cancel': (_, id) => agent.cancelBill(id),
  'POST /api/bills/:id/remove': async (_, id) => agent.removeBill(id),

  'POST /api/requests': async (request) => ({
    request: await prepareRequest(await json<ActionInput>(request)),
  }),
  'POST /api/approvals': async (request) => {
    const { request: message, signature } = await json<{ request: string; signature: string }>(request);
    return { tx: await deliver(message, signature) };
  },
};

async function state(): Promise<State> {
  const { vault } = data;
  const network = { label: NETWORK.label, real: NETWORK.real, explorer: NETWORK.explorer, backup: PATHS.data };
  // Only real money needs its fees paid by hand.
  const fees = NETWORK.real ? await chain.feeAccount() : null;
  if (!vault) return { vault: null, bills: [], network, fees };
  const [rules, suppliers, balance] = await Promise.all([
    chain.overview(vault),
    ledger.suppliers(vault),
    chain.balance(vault),
  ]);
  return {
    network,
    fees,
    bills: data.bills,
    vault: {
      address: vault,
      fingerprint: fingerprint(rules.approver),
      balance: balance.toString(),
      perPayment: rules.perPayment.toString(),
      perDay: rules.perDay.toString(),
      spentToday: rules.spentToday.toString(),
      suppliers,
    },
  };
}

class FileReply {
  bytes: Uint8Array;
  mediaType: string;
  constructor(bytes: Uint8Array, mediaType: string) {
    this.bytes = bytes;
    this.mediaType = mediaType;
  }
}

const server = createServer(async (request, response) => {
  try {
    // Other websites open in the same browser must not be able to use this server.
    const { host = '', origin } = request.headers;
    if (!HOSTS.includes(host) || (origin && origin !== `http://${host}`)) {
      return send(response, 403, 'text/plain', 'Open this app at http://localhost:' + PORT);
    }
    const { pathname } = new URL(request.url!, `http://${host}`);
    if (!pathname.startsWith('/api/')) return await sendPage(response, pathname);

    const [, id = ''] = /^\/api\/bills\/([\w-]+)\//.exec(pathname) ?? [];
    const handler = routes[`${request.method} ${id ? pathname.replace(id, ':id') : pathname}`];
    if (!handler) return send(response, 404, 'application/json', '{"error":"Not found"}');

    const result = await handler(request, id);
    if (result instanceof FileReply) return send(response, 200, result.mediaType, result.bytes);
    send(response, 200, 'application/json', JSON.stringify(result ?? {}));
  } catch (error) {
    const status = error instanceof UserError ? 400 : 500;
    send(response, status, 'application/json', JSON.stringify({ error: explain(error) }));
  }
});

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
};

async function sendPage(response: ServerResponse, pathname: string) {
  const path = join(PATHS.desk, normalize(pathname === '/' ? '/index.html' : pathname));
  try {
    send(response, 200, TYPES[extname(path)] ?? 'application/octet-stream', await readFile(path));
  } catch {
    const missing = pathname === '/' ? 'Run "npm run setup" first.' : 'Not found';
    send(response, 404, 'text/plain', missing);
  }
}

function send(response: ServerResponse, status: number, type: string, body: string | Uint8Array) {
  response.writeHead(status, {
    'content-type': type,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'SAMEORIGIN',
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function body(request: IncomingMessage, limit: number): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > limit) throw new UserError('That file is too large. Bills of up to 15 MB can be read.');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

async function json<T>(request: IncomingMessage): Promise<T> {
  return JSON.parse(Buffer.from(await body(request, 64 * 1024)).toString() || '{}') as T;
}

// With real money, don't start against the wrong network or one that can't run the vault.
if (NETWORK.real) await chain.checkNetwork();

// Only this computer can connect.
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Axill is running at http://localhost:${PORT}`);
  if (NETWORK.real) console.log(`REAL MONEY: this is Stellar mainnet. Keep a private backup of ${PATHS.data}.`);
  agent.resume();
});
