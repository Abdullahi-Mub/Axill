/** What the desk's server and its page say to each other. Amounts are strings of whole units. */

export interface Step {
  result: 'ok' | 'note' | 'stop';
  title: string;
  detail: string;
}

export interface BillFields {
  supplier: string;
  invoice: string;
  amount: string;
  currency: string;
}

export type BillState = 'reading' | 'stopped' | 'waiting' | 'paid' | 'cancelled';

export interface Bill {
  id: string;
  fileName: string;
  mediaType: string;
  sha256: string;
  addedAt: string;
  state: BillState;
  /** Everything the document says, as text. */
  text: string;
  /** Read from a picture, so single characters may be wrong. */
  scanned: boolean;
  fields: BillFields | null;
  /** Fields a person corrected are not checked against the document. */
  correctedByHand: boolean;
  steps: Step[];
  /** What the AI agent did, in order. Empty when a person typed the details. */
  trail: string[];
  supplierId?: number;
  supplierName?: string;
  payTo?: string;
  amount?: string;
  paymentId?: string;
  expiresAt?: number;
  stagedTx?: string;
  paidTx?: string;
}

export interface SupplierRow {
  id: number;
  name: string;
  payTo: string;
  active: boolean;
  /** When the phone approved exactly these details, or null if this computer has no record of it. */
  approvedAt: string | null;
}

export interface VaultView {
  address: string;
  fingerprint: string;
  balance: string;
  perPayment: string;
  perDay: string;
  spentToday: string;
  suppliers: SupplierRow[];
}

export interface State {
  vault: VaultView | null;
  bills: Bill[];
  network: {
    label: string;
    real: boolean;
    explorer: string;
    /** The folder holding this computer's keys and records. */
    backup: string;
  };
  /** The account that pays Stellar's fees, when a person has to fill it. */
  fees: { address: string; xlm: string | null } | null;
}

export type ActionInput =
  | { kind: 'pay'; billId: string }
  | { kind: 'addSupplier'; name: string; payTo: string }
  | { kind: 'updateSupplier'; supplierId: number; name: string; payTo: string }
  | { kind: 'removeSupplier'; supplierId: number }
  | { kind: 'setLimits'; perPayment: string; perDay: string };
