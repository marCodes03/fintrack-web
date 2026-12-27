import { EntryInput, EntryPatch, TX_TYPES, TxType } from '../services/ledger.service';

export type Validated<T> = { ok: true; value: T } | { ok: false; message: string };

export const MAX_AMOUNT = 999_999_999.99;
const MONEY_TEXT = /^\d+(\.\d{1,2})?$/;

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

/**
 * Reads money from a number or numeric text. Never uses parseFloat, which reads "12abc" as 12.
 * Returns null unless the text is digits with at most 2 decimals.
 */
export function readMoney(raw: unknown): number | null {
  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    text = String(raw);
  } else if (typeof raw === 'string') {
    text = raw.trim();
  } else {
    return null;
  }
  if (!MONEY_TEXT.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) && n <= MAX_AMOUNT ? n : null;
}

const SIGNED_MONEY_TEXT = /^-?\d+(\.\d{1,2})?$/;

/** Like readMoney, but may be negative (a credit card balance is negative while money is owed). */
export function readSignedMoney(raw: unknown): number | null {
  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    text = String(raw);
  } else if (typeof raw === 'string') {
    text = raw.trim();
  } else {
    return null;
  }
  if (!SIGNED_MONEY_TEXT.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) && Math.abs(n) <= MAX_AMOUNT ? n : null;
}

const AMOUNT_MSG = 'Enter an amount above 0, with up to 2 decimals.';
const FEE_MSG = 'Enter a fee of 0 or more.';
const TITLE_MSG = 'Enter a title.';
const ACCOUNT_MSG = 'Choose an account.';
const PAIR_MSG = 'Choose two different accounts.';
const DATE_MSG = 'Enter a valid date.';
const EXPENSE_TYPE_MSG = 'Choose fixed or variable.';

/** Postgres refuses text with a NUL character, which would surface as a 500. */
const hasNul = (v: unknown): boolean => typeof v === 'string' && v.includes('\u0000');
const isBlank = (v: unknown): boolean => v === undefined || v === null || v === '';
const moves = (type: string): boolean => type === 'TRANSFER' || type === 'SAVINGS';

function readTitle(raw: unknown): string | null {
  if (typeof raw !== 'string' || hasNul(raw)) return null;
  const t = raw.trim();
  return t.length >= 1 && t.length <= 200 ? t : null;
}

export function readDate(raw: unknown): Date | null | undefined {
  if (isBlank(raw)) return null;
  if (typeof raw !== 'string') return undefined;
  if (!/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(raw)) return undefined;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return undefined;
  // JavaScript rolls 2026-02-31 over to March 3rd: a day that doesn't exist is refused instead.
  const [y, m, day] = raw.slice(0, 10).split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, day));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== day) return undefined;
  return d;
}

/** Optional text, 8-64 characters. */
export function readClientRequestId(raw: unknown): Validated<string | null> {
  if (isBlank(raw)) return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 64 || hasNul(raw)) return fail('Invalid request ID.');
  return { ok: true, value: raw };
}

export interface CreateFields { input: EntryInput; clientRequestId: string | null }

/** Validates the body of POST /api/transactions. */
export function validateCreate(body: Record<string, unknown>): Validated<CreateFields> {
  const type = body['type'];
  if (typeof type !== 'string' || !(TX_TYPES as readonly string[]).includes(type)) return fail('Choose a valid transaction type.');

  const amount = readMoney(body['amount']);
  if (amount === null || amount <= 0) return fail(AMOUNT_MSG);

  let transferFee = 0;
  if (type === 'TRANSFER' && !isBlank(body['transferFee'])) {
    const fee = readMoney(body['transferFee']);
    if (fee === null) return fail(FEE_MSG);
    transferFee = fee;
  }

  const description = readTitle(body['description']);
  if (description === null) return fail(TITLE_MSG);

  const accountId = body['accountId'];
  if (typeof accountId !== 'string' || accountId === '' || hasNul(accountId)) return fail(ACCOUNT_MSG);

  let toAccountId: string | null = null;
  if (moves(type)) {
    const to = body['toAccountId'];
    if (typeof to !== 'string' || to === '' || to === accountId || hasNul(to)) return fail(PAIR_MSG);
    toAccountId = to;
  }

  const expenseDate = readDate(body['expenseDate']);
  if (expenseDate === undefined) return fail(DATE_MSG);

  let expenseType: string | null = null;
  if (type === 'EXPENSE') {
    const raw = body['expenseType'];
    if (isBlank(raw)) expenseType = 'VARIABLE';
    else if (raw === 'FIXED' || raw === 'VARIABLE') expenseType = raw;
    else return fail(EXPENSE_TYPE_MSG);
  }

  const category = body['category'];
  if ((!isBlank(category) && typeof category !== 'string') || hasNul(category)) return fail('Choose a category.');

  const requestId = readClientRequestId(body['clientRequestId']);
  if (!requestId.ok) return requestId;

  return {
    ok: true,
    value: {
      clientRequestId: requestId.value,
      input: {
        type: type as TxType, description, category: (category as string) || 'General', amount, transferFee,
        accountId, toAccountId, expenseType, expenseDate
      }
    }
  };
}

/** The stored fields a PUT is compared with. */
export interface StoredEntry {
  type: string;
  amount: number;
  transferFee: number;
  accountId: string | null;
  toAccountId: string | null;
  description: string;
  category: string;
}

/**
 * Validates only the fields a PUT sent. A value equal to the stored one is left out of the patch and not
 * checked again, so editing only the title of an old record can never fail on its other fields.
 */
export function validatePatch(body: Record<string, unknown>, stored: StoredEntry): Validated<EntryPatch> {
  const patch: EntryPatch = {};
  const sent = (k: string): boolean => body[k] !== undefined;

  // Title and category equal to the stored ones are not checked again (an old record may not meet today's rules).
  if (sent('description') && body['description'] !== stored.description) {
    const description = readTitle(body['description']);
    if (description === null) return fail(TITLE_MSG);
    patch.description = description;
  }

  if (sent('category') && body['category'] !== stored.category) {
    if (typeof body['category'] !== 'string' || body['category'] === '' || hasNul(body['category'])) return fail('Choose a category.');
    patch.category = body['category'] as string;
  }

  if (sent('amount')) {
    if (typeof body['amount'] === 'number' && body['amount'] === stored.amount) {
      // unchanged
    } else {
      const amount = readMoney(body['amount']);
      if (amount === null || amount <= 0) return fail(AMOUNT_MSG);
      if (amount !== stored.amount) patch.amount = amount;
    }
  }

  if (stored.type === 'TRANSFER' && sent('transferFee') && !isBlank(body['transferFee'])) {
    const same = typeof body['transferFee'] === 'number' && body['transferFee'] === stored.transferFee;
    if (!same) {
      const fee = readMoney(body['transferFee']);
      if (fee === null) return fail(FEE_MSG);
      if (fee !== stored.transferFee) patch.transferFee = fee;
    }
  }

  const readAccount = (k: 'accountId' | 'toAccountId'): string | null | undefined => {
    if (!sent(k)) return undefined;
    const v = body[k];
    return isBlank(v) ? null : typeof v === 'string' && !hasNul(v) ? v : undefined;
  };
  const accountId = readAccount('accountId');
  if (sent('accountId')) {
    if (accountId === undefined) return fail(ACCOUNT_MSG);
    if (accountId !== stored.accountId) {
      if (accountId === null) return fail(ACCOUNT_MSG);
      patch.accountId = accountId;
    }
  }
  if (moves(stored.type) && sent('toAccountId')) {
    const to = readAccount('toAccountId');
    if (to === undefined) return fail(PAIR_MSG);
    if (to !== stored.toAccountId) {
      if (to === null) return fail(PAIR_MSG);
      patch.toAccountId = to;
    }
  }
  if (moves(stored.type)) {
    const nextFrom = patch.accountId ?? stored.accountId;
    const nextTo = patch.toAccountId ?? stored.toAccountId;
    if ((patch.accountId !== undefined || patch.toAccountId !== undefined) && nextFrom === nextTo) return fail(PAIR_MSG);
  }

  if (sent('expenseDate')) {
    const d = readDate(body['expenseDate']);
    if (d === undefined) return fail(DATE_MSG);
    patch.expenseDate = d;
  }

  if (stored.type === 'EXPENSE' && sent('expenseType') && !isBlank(body['expenseType'])) {
    if (body['expenseType'] !== 'FIXED' && body['expenseType'] !== 'VARIABLE') return fail(EXPENSE_TYPE_MSG);
    patch.expenseType = body['expenseType'] as string;
  }

  return { ok: true, value: patch };
}
