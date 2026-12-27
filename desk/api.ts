import type { ActionInput, BillFields, State } from '../shared/api.ts';

/** Throws an Error whose message can be shown to the person. */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/${path}`, init);
  } catch {
    throw new Error('Countersign isn’t running on this computer. Start it again with "npm start".');
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result as T;
}

const post = <T = unknown>(path: string, body: unknown = {}) =>
  call<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const api = {
  state: () => call<State>('state'),
  createVault: (key: string, perPayment: string, perDay: string) => post('vault', { key, perPayment, perDay }),
  fund: (amount: string) => post('fund', { amount }),
  addBill: (file: File) =>
    call<{ id: string }>('bills', {
      method: 'POST',
      headers: { 'x-file-name': encodeURIComponent(file.name) },
      body: file,
    }),
  recheck: (id: string, fields?: BillFields) => post(`bills/${id}/recheck`, { fields }),
  cancel: (id: string) => post(`bills/${id}/cancel`),
  remove: (id: string) => post(`bills/${id}/remove`),
  request: async (action: ActionInput) => (await post<{ request: string }>('requests', action)).request,
  approve: async (request: string, signature: string) =>
    (await post<{ tx: string }>('approvals', { request, signature })).tx,
};
