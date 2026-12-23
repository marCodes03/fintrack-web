import { Prisma, PrismaClient, Transaction } from '@prisma/client';

export const TX_TYPES = ['INCOME', 'EXPENSE', 'TRANSFER', 'SAVINGS'] as const;
export type TxType = (typeof TX_TYPES)[number];

/** The parts of a transaction that move money. */
export interface MoneyEntry {
  type: string;
  amount: number;
  transferFee: number;
  accountId: string | null;
  toAccountId: string | null;
}

export interface EntryInput extends MoneyEntry {
  description: string;
  category: string;
  expenseType: string | null;
  expenseDate: Date | null;
}

export interface LedgerAccount {
  id: string;
  name: string;
  type: string;
  balance: number;
  archivedAt: Date | string | null;
}

/** A rule the user can act on. Routes send `status`, `code` and `message` to the client as they are. */
export class LedgerError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const cents = (n: number): number => Math.round(n * 100);
const peso = (c: number): string =>
  (c < 0 ? '-' : '') + '₱' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const movesBetweenAccounts = (type: string): boolean => type === 'TRANSFER' || type === 'SAVINGS';

/** What one entry does to each account, in centavos. The only place the balance rules are written. */
export function effectsOf(e: MoneyEntry): Map<string, number> {
  const out = new Map<string, number>();
  const add = (id: string | null, c: number) => { if (id) out.set(id, (out.get(id) ?? 0) + c); };
  const amount = cents(e.amount);
  if (e.type === 'INCOME') add(e.accountId, amount);
  else if (e.type === 'EXPENSE') add(e.accountId, -amount);
  else if (movesBetweenAccounts(e.type)) {
    add(e.accountId, -(amount + (e.type === 'TRANSFER' ? cents(e.transferFee) : 0)));
    add(e.toAccountId, amount);
  } else throw new LedgerError(400, 'INVALID_TYPE', 'Choose a valid transaction type.');
  return out;
}

/** True when a deleted account left this entry without the link needed to reverse it correctly. */
export function isUnlinked(e: MoneyEntry): boolean {
  return movesBetweenAccounts(e.type) && (!e.accountId || !e.toAccountId);
}

/**
 * New balances after undoing `removed` and applying `added`. Pure, so the database and the mock store share it.
 * Only the net change counts: an edit that improves a low balance passes, one that worsens it below zero does not.
 */
export function computeBalances(accounts: LedgerAccount[], removed: MoneyEntry[], added: MoneyEntry[]): Map<string, number> {
  const delta = new Map<string, number>();
  const merge = (e: MoneyEntry, sign: 1 | -1) =>
    effectsOf(e).forEach((c, id) => delta.set(id, (delta.get(id) ?? 0) + sign * c));
  removed.forEach(e => merge(e, -1));
  added.forEach(e => merge(e, 1));

  const byId = new Map(accounts.map(a => [a.id, a]));
  const next = new Map<string, number>();
  for (const [id, change] of delta) {
    const acc = byId.get(id);
    if (!acc) throw new LedgerError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    if (change === 0) continue;
    if (acc.archivedAt) {
      throw new LedgerError(409, 'ACCOUNT_ARCHIVED', `${acc.name} is archived. Restore it first, then try again.`);
    }
    const balance = cents(acc.balance) + change;
    if (acc.type !== 'CREDIT' && change < 0 && balance < 0) {
      throw new LedgerError(400, 'INSUFFICIENT_BALANCE',
        `Not enough money in ${acc.name}. It has ${peso(cents(acc.balance))}, and this would leave ${peso(balance)}.`);
    }
    next.set(id, balance / 100);
  }
  return next;
}

/** Locks the accounts involved, then writes their new balances. Call inside a transaction. */
export async function applyLedgerChange(
  db: Prisma.TransactionClient, userId: string, removed: MoneyEntry[], added: MoneyEntry[]
): Promise<void> {
  const ids = [...new Set([...removed, ...added].flatMap(e => [e.accountId, e.toAccountId]).filter((x): x is string => !!x))];
  if (!ids.length) return;
  // Always lock in id order, so two requests can never wait on each other.
  const accounts = await db.$queryRaw<LedgerAccount[]>`
    SELECT "id", "name", "type", "balance"::float8 AS "balance", "archivedAt" FROM "Account"
    WHERE "id" IN (${Prisma.join(ids)}) AND "userId" = ${userId} ORDER BY "id" FOR UPDATE`;
  if (accounts.length !== ids.length) throw new LedgerError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
  for (const [id, balance] of computeBalances(accounts, removed, added)) {
    await db.account.update({ where: { id }, data: { balance } });
  }
}

/** Locks the user's transaction rows in id order and returns the ones that exist. */
async function lockEntries(db: Prisma.TransactionClient, userId: string, ids: string[]): Promise<Transaction[]> {
  if (!ids.length) return [];
  await db.$queryRaw`SELECT "id" FROM "Transaction"
    WHERE "id" IN (${Prisma.join(ids)}) AND "userId" = ${userId} ORDER BY "id" FOR UPDATE`;
  return db.transaction.findMany({ where: { id: { in: ids }, userId } });
}

const UNLINKED_MESSAGE =
  "This record is linked to a deleted account, so its amount and accounts can't be changed and it can't be deleted.";

/** True when a repeated request carries the same details as the record it created. */
function isSameEntry(saved: Transaction, input: EntryInput): boolean {
  return saved.type === input.type && saved.description === input.description && saved.category === input.category
    && cents(saved.amount) === cents(input.amount) && cents(saved.transferFee) === cents(input.transferFee)
    && saved.accountId === input.accountId && saved.toAccountId === input.toAccountId
    && saved.expenseType === input.expenseType
    && (saved.expenseDate?.getTime() ?? null) === (input.expenseDate?.getTime() ?? null);
}

/** The first result of a repeated request. Different details are refused, never dropped silently. */
function repeated(saved: Transaction, input: EntryInput): { created: false; transaction: Transaction } {
  if (!isSameEntry(saved, input)) {
    throw new LedgerError(409, 'REQUEST_ID_REUSED', 'Your first save went through with different details. Check the list and edit that record instead.');
  }
  return { created: false, transaction: saved };
}

/** Creates an entry once per clientRequestId. `created` is false when a retry returned the first result. */
export async function createEntry(
  prisma: PrismaClient, userId: string, input: EntryInput, clientRequestId: string | null
): Promise<{ created: boolean; transaction: Transaction }> {
  const findPrevious = () => clientRequestId
    ? prisma.transaction.findUnique({ where: { userId_clientRequestId: { userId, clientRequestId } } })
    : Promise.resolve(null);
  const previous = await findPrevious();
  if (previous) return repeated(previous, input);
  try {
    const transaction = await prisma.$transaction(async db => {
      // Lock the accounts before the insert. Inserting first takes a weaker lock on them and can deadlock.
      await applyLedgerChange(db, userId, [], [input]);
      return db.transaction.create({ data: { ...input, userId, clientRequestId } });
    });
    return { created: true, transaction };
  } catch (err) {
    // The same request may have finished while this one waited. Return its result instead of an error.
    const first = await findPrevious();
    if (first) return repeated(first, input);
    throw err;
  }
}

export type EntryPatch = Partial<Omit<EntryInput, 'type'>>;

/** Updates an entry and moves the balance difference. Fields missing from `patch` stay as they are. */
export async function updateEntry(prisma: PrismaClient, userId: string, id: string, patch: EntryPatch): Promise<Transaction> {
  return prisma.$transaction(async db => {
    const [old] = await lockEntries(db, userId, [id]);
    if (!old) throw new LedgerError(404, 'NOT_FOUND', 'Transaction not found.');
    const next: MoneyEntry = {
      type: old.type,
      amount: patch.amount ?? old.amount,
      transferFee: patch.transferFee ?? old.transferFee,
      accountId: patch.accountId === undefined ? old.accountId : patch.accountId,
      toAccountId: patch.toAccountId === undefined ? old.toAccountId : patch.toAccountId
    };
    const moneyChanged = cents(next.amount) !== cents(old.amount) || cents(next.transferFee) !== cents(old.transferFee)
      || next.accountId !== old.accountId || next.toAccountId !== old.toAccountId;
    if (moneyChanged) {
      if (isUnlinked(old) || !old.accountId) throw new LedgerError(409, 'UNLINKED', UNLINKED_MESSAGE);
      if (!next.accountId || isUnlinked(next)) throw new LedgerError(400, 'ACCOUNT_REQUIRED', 'Choose an account.');
      if (next.accountId === next.toAccountId) throw new LedgerError(400, 'SAME_ACCOUNT', 'Choose two different accounts.');
      await applyLedgerChange(db, userId, [old], [next]);
    }
    return db.transaction.update({ where: { id }, data: patch });
  });
}

/** Deletes entries and undoes their effect as one change: either all of them go or none do. */
export async function deleteEntries(prisma: PrismaClient, userId: string, ids: string[]): Promise<{ deletedIds: string[]; skippedIds: string[] }> {
  const unique = [...new Set(ids)];
  return prisma.$transaction(async db => {
    const rows = await lockEntries(db, userId, unique);
    if (rows.some(isUnlinked)) throw new LedgerError(409, 'UNLINKED', UNLINKED_MESSAGE);
    await applyLedgerChange(db, userId, rows, []);
    const deletedIds = rows.map(r => r.id);
    await db.transaction.deleteMany({ where: { id: { in: deletedIds }, userId } });
    return { deletedIds, skippedIds: unique.filter(id => !deletedIds.includes(id)) };
  });
}
