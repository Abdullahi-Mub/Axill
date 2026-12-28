import '@fontsource-variable/host-grotesk/index.css';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource/spline-sans-mono/latin-400.css';
import '../shared/ui/base.css';
import './desk.css';
import { formatAmount } from '../shared/amount.ts';
import type { Bill, BillState, State, Step, SupplierRow, VaultView } from '../shared/api.ts';
import { cheque } from '../shared/ui/cheque.ts';
import { addressText, h } from '../shared/ui/dom.ts';
import { api } from './api.ts';
import { approveOnPhone, correctForm, depositInfo, fundForm, limitsForm, supplierForm } from './dialogs.ts';
import { setup } from './setup.ts';

type Tab = 'bills' | 'suppliers' | 'vault';

const top = document.querySelector<HTMLElement>('#top')!;
const app = document.querySelector<HTMLElement>('#app')!;
const notice = h('p', { class: 'notice', role: 'alert', hidden: true });
let state: State;
let tab: Tab = 'bills';
let selected: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let drawn = '';

const LABELS: Record<BillState, string> = {
  reading: 'Reading',
  stopped: 'Stopped',
  waiting: 'Waiting for approval',
  paid: 'Paid',
  cancelled: 'Cancelled',
};

async function refresh() {
  clearTimeout(timer);
  try {
    state = await api.state();
  } finally {
    // Keep looking while a bill is being read, even if one look fails.
    const busy = !state || state.bills.some((bill) => bill.state === 'reading');
    if (busy) timer = setTimeout(() => void attempt(refresh), 2000);
  }
  // Redraw only on a real change, so a poll never steals the keyboard focus.
  const next = JSON.stringify(state);
  if (next !== drawn) draw();
  drawn = next;
}

/** Runs something and shows the reason if it fails. */
async function attempt(run: () => Promise<unknown>) {
  try {
    await run();
    notice.hidden = true;
  } catch (error) {
    notice.textContent = (error as Error).message;
    notice.hidden = false;
  }
}

/** A button that can't be pressed twice while it works. */
function action(label: string, run: () => Promise<unknown>, kind = '') {
  const button = h('button', { type: 'button', class: kind }, label);
  button.onclick = async () => {
    button.disabled = true;
    await attempt(run);
    button.disabled = false;
  };
  return button;
}

const link = (tx: string, label: string) =>
  h('a', { href: `${state.network.explorer}/tx/${tx}`, target: '_blank', rel: 'noreferrer' }, label);

function draw() {
  const { vault } = state;
  document.body.classList.toggle('real', state.network.real);
  drawTop(vault);
  if (!vault) return setup(app, state, refresh);
  const page = { bills: billsPage, suppliers: suppliersPage, vault: vaultPage }[tab];
  app.replaceChildren(notice, page(vault));
}

function drawTop(vault: VaultView | null) {
  const tabs: [Tab, string][] = [['bills', 'Bills'], ['suppliers', 'Vendor ledger'], ['vault', 'Vault']];
  top.replaceChildren(
    h('nav', {}, ...(vault ? tabs : []).map(([id, label]) =>
      h('button', {
        type: 'button',
        'aria-current': tab === id ? 'page' : undefined,
        onclick: () => {
          tab = id;
          draw();
        },
      }, label),
    )),
    h('strong', { class: 'wordmark' }, 'Axill'),
    h('p', { class: 'network' }, vault ? `${formatAmount(BigInt(vault.balance))} USDC in the vault` : '', h('span', {}, state.network.label)),
  );
}

// ---- Bills -----------------------------------------------------------------

function billsPage(): HTMLElement {
  const { bills } = state;
  const bill = bills.find((bill) => bill.id === selected) ?? bills[0];
  return h(
    'div',
    { class: 'bills' },
    h('section', { class: 'inbox', 'aria-label': 'Inbox' }, dropZone(), h('ul', {}, ...bills.map((row) => billRow(row, row === bill)))),
    bill ? billDetail(bill) : emptyInbox(),
  );
}

function dropZone() {
  const input = h('input', { type: 'file', multiple: true, accept: '.pdf,.png,.jpg,.jpeg,.txt,.eml', class: 'file' });
  const zone = h('label', { class: 'drop' }, h('strong', {}, 'Drop bills here'), h('span', {}, 'or choose files'), input);
  const add = (files: FileList | null | undefined) =>
    attempt(async () => {
      for (const file of files ?? []) selected = (await api.addBill(file)).id;
      await refresh();
    });
  input.onchange = () => void add(input.files);
  zone.ondragover = (event) => {
    event.preventDefault();
    zone.classList.add('over');
  };
  zone.ondragleave = () => zone.classList.remove('over');
  zone.ondrop = (event) => {
    event.preventDefault();
    zone.classList.remove('over');
    void add(event.dataTransfer?.files);
  };
  return zone;
}

function billRow(bill: Bill, current: boolean) {
  const units = bill.amount ? `${formatAmount(BigInt(bill.amount))} USDC` : '';
  return h(
    'li',
    {},
    h(
      'button',
      {
        type: 'button',
        class: 'bill-row',
        'aria-current': current ? 'true' : undefined,
        onclick: () => {
          selected = bill.id;
          draw();
        },
      },
      h('strong', {}, bill.supplierName ?? bill.fields?.supplier ?? bill.fileName),
      h('span', { class: 'units' }, units),
      h('span', { class: `state ${bill.state}` }, LABELS[bill.state]),
      h('small', {}, bill.fields?.invoice ?? ''),
    ),
  );
}

function emptyInbox() {
  return h(
    'section',
    { class: 'detail empty' },
    h('h1', {}, 'No bills yet'),
    h('p', {}, 'Add a PDF, a picture or a text file. It is read on this computer and never sent to an outside AI service.'),
    state.vault!.suppliers.some((row) => row.active)
      ? null
      : h('p', {}, 'Add your suppliers first. A bill from someone who isn’t on your list is always stopped.'),
  );
}

function billDetail(bill: Bill) {
  return h(
    'section',
    { class: `detail ${bill.state}` },
    h('header', {}, h('h1', {}, headline(bill)), h('a', { href: `/api/bills/${bill.id}/file`, target: '_blank' }, bill.fileName)),
    bill.paymentId && bill.state !== 'stopped' && bill.state !== 'reading' ? paymentCheque(bill) : null,
    h('div', { class: 'actions' }, ...billActions(bill)),
    bill.state === 'reading'
      ? h('p', { class: 'working', role: 'status' }, 'The AI agent is working on this bill, on this computer. This can take a minute or two.')
      : null,
    trail(bill.trail ?? []),
    bill.state === 'reading' ? null : checks(bill.steps),
  );
}

function headline(bill: Bill): string {
  switch (bill.state) {
    case 'reading':
      return 'Reading this bill';
    case 'stopped':
      return `Stopped: ${lowerFirst(bill.steps.at(-1)?.title ?? 'could not finish')}`;
    case 'waiting':
      return (bill.expiresAt ?? Infinity) * 1000 < Date.now() ? 'Approval window has passed' : 'Ready for your approval';
    case 'paid':
      return 'Paid';
    case 'cancelled':
      return 'Cancelled';
  }
}

const lowerFirst = (text: string) => (/^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text);

function paymentCheque(bill: Bill) {
  return cheque({
    name: bill.supplierName!,
    payTo: bill.payTo!,
    amount: BigInt(bill.amount!),
    invoice: bill.fields!.invoice,
    number: bill.paymentId!,
    signed: bill.state === 'paid',
  });
}

function billActions(bill: Bill): Node[] {
  const again = action('Check again', async () => {
    await api.recheck(bill.id);
    await refresh();
  }, 'plain');
  const remove = action('Remove', async () => {
    await api.remove(bill.id);
    await refresh();
  }, 'plain');

  switch (bill.state) {
    case 'reading':
      return [];
    case 'waiting':
      return [
        action('Approve on phone', async () => {
          try {
            await approveOnPhone({ kind: 'pay', billId: bill.id }, refresh);
          } catch (error) {
            await refresh();
            throw error;
          }
        }),
        action('Cancel payment', async () => {
          await api.cancel(bill.id);
          await refresh();
        }, 'plain'),
        ...(bill.stagedTx ? [link(bill.stagedTx, 'See it waiting on Stellar')] : []),
      ];
    case 'paid':
      return bill.paidTx ? [link(bill.paidTx, 'See the payment on Stellar')] : [];
    case 'cancelled':
      return [again, remove];
    case 'stopped': {
      const unknown = bill.steps.at(-1)?.title === 'Unknown supplier';
      return [
        unknown
          ? action('Add this supplier', async () => supplierForm(refresh, state.network.real, undefined, bill.fields?.supplier))
          : null,
        again,
        bill.text ? action('Correct the details', async () => correctForm(bill, refresh), 'plain') : null,
        remove,
      ].filter((node) => node !== null);
    }
  }
}

const RESULTS: Record<Step['result'], string> = { ok: 'Passed', note: 'Note', stop: 'Stopped' };

function trail(done: string[]) {
  if (done.length === 0) return null;
  return h('div', { class: 'trail' }, h('h2', {}, 'What the AI agent did'), h('ol', {}, ...done.map((line) => h('li', {}, line))));
}

function checks(steps: Step[]) {
  return h(
    'ol',
    { class: 'checks', 'aria-label': 'Checks' },
    ...steps.map((step) =>
      h('li', { class: step.result }, h('span', { class: 'result' }, RESULTS[step.result]), h('div', {}, h('strong', {}, step.title), h('p', {}, step.detail))),
    ),
  );
}

// ---- Suppliers -------------------------------------------------------------

function suppliersPage(vault: VaultView) {
  const active = vault.suppliers.filter((row) => row.active);
  return h(
    'section',
    { class: 'page' },
    h('header', {}, h('h1', {}, 'Vendor ledger'), action('Add a supplier', async () => supplierForm(refresh, state.network.real))),
    h('p', { class: 'lead' }, 'Bills are checked against this list. The vault keeps its own copy and pays nobody else. Every change needs your offline phone.'),
    active.length > 0
      ? h('ul', { class: 'suppliers' }, ...active.map(supplierRow))
      : h('p', {}, 'No suppliers yet.'),
  );
}

function supplierRow(row: SupplierRow) {
  return h(
    'li',
    {},
    h('div', {}, h('strong', {}, row.name), addressText(row.payTo), h('small', { class: row.approvedAt ? undefined : 'error' }, supplierHistory(row))),
    h('div', { class: 'actions' },
      action('Change', async () => supplierForm(refresh, state.network.real, row), 'plain'),
      action('Remove', () => approveOnPhone({ kind: 'removeSupplier', supplierId: row.id }, refresh), 'danger')),
  );
}

function supplierHistory(row: SupplierRow): string {
  if (!row.approvedAt) {
    return 'In the vault, but this computer has no record of its approval. Bills are stopped until you confirm the details and approve them again with Change.';
  }
  const paid = state.bills.filter((bill) => bill.state === 'paid' && bill.supplierId === row.id);
  const total = paid.reduce((sum, bill) => sum + BigInt(bill.amount!), 0n);
  const approved = new Date(row.approvedAt).toLocaleDateString([], { dateStyle: 'medium' });
  const bills = paid.length === 1 ? '1 bill' : `${paid.length} bills`;
  return `Approved ${approved}. ${paid.length > 0 ? `${bills} paid, ${formatAmount(total)} USDC in all.` : 'Nothing paid yet.'}`;
}

// ---- Vault -----------------------------------------------------------------

function vaultPage(vault: VaultView) {
  const usdc = (units: string) => `${formatAmount(BigInt(units))} USDC`;
  return h(
    'section',
    { class: 'page' },
    h('header', {}, h('h1', {}, 'Vault'), action(state.network.real ? 'Add USDC' : 'Add test USDC', async () => (state.network.real ? depositInfo(vault) : fundForm(vault, refresh))), action('Change limits', async () => limitsForm(vault, refresh), 'plain')),
    h(
      'dl',
      {},
      h('dt', {}, 'Balance'), h('dd', {}, usdc(vault.balance)),
      h('dt', {}, 'Most for one payment'), h('dd', {}, usdc(vault.perPayment)),
      h('dt', {}, 'Paid today (UTC)'), h('dd', {}, `${usdc(vault.spentToday)} of ${usdc(vault.perDay)}`),
      h('dt', {}, 'Approval phone'), h('dd', { class: 'mono' }, vault.fingerprint),
      h('dt', {}, 'Address on Stellar'), h('dd', {}, h('a', { href: `${state.network.explorer}/contract/${vault.address}`, target: '_blank', rel: 'noreferrer' }, addressText(vault.address))),
      ...(state.fees ? [h('dt', {}, 'XLM for network fees'), h('dd', {}, `${state.fees.xlm ?? '0'} XLM at `, addressText(state.fees.address))] : []),
    ),
    state.network.real
      ? h('p', { class: 'notice' }, h('strong', {}, 'Back up this computer’s Axill folder. '), 'Only this computer’s key can line up payments. If it is lost, the USDC in this vault can’t be moved, even with the phone. Keep a private copy of ', h('span', { class: 'mono' }, state.network.backup))
      : null,
  );
}

app.replaceChildren(notice);
void attempt(refresh);
