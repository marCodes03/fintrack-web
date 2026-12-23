# Code: ledger service and tests

Used by Phase 2, task 2.3. Copy both files as they are.

**Tested:** 14 of 14 tests passed, three runs in a row, on PostgreSQL 16 with Prisma 6.19.3 and Node 22, and it type-checks in strict mode. The test run used Prisma's JavaScript driver (`@prisma/adapter-pg`), not the default engine this repo uses, and only the User, Account and Transaction tables. Run the tests again in the repo before relying on it.

Do not "simplify" these parts:
- `createEntry` changes balances **before** inserting the row. The other way round can deadlock.
- The `catch` in `createEntry` looks for the first request's result before rethrowing. Without it, a retry of a successful save can report "not enough money".
- `computeBalances` checks the net change, not each step.

## `server/src/services/ledger.service.ts`
```ts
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

/** Creates an entry once per clientRequestId. `created` is false when a retry returned the first result. */
export async function createEntry(
  prisma: PrismaClient, userId: string, input: EntryInput, clientRequestId: string | null
): Promise<{ created: boolean; transaction: Transaction }> {
  const findPrevious = () => clientRequestId
    ? prisma.transaction.findUnique({ where: { userId_clientRequestId: { userId, clientRequestId } } })
    : Promise.resolve(null);
  const previous = await findPrevious();
  if (previous) return { created: false, transaction: previous };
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
    if (first) return { created: false, transaction: first };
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
```

## `server/test/ledger.test.ts`
```ts
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createEntry, deleteEntries, EntryInput, updateEntry } from '../src/services/ledger.service';

const prisma = new PrismaClient();
let user: string, other: string;
const ids: Record<string, string> = {};

const entry = (p: Partial<EntryInput>): EntryInput => ({
  description: 'Test', category: 'General', type: 'EXPENSE', amount: 100, transferFee: 0,
  accountId: ids['bank'], toAccountId: null, expenseType: null, expenseDate: null, ...p
});
const bal = async (k: string) => (await prisma.account.findUniqueOrThrow({ where: { id: ids[k] } })).balance;
const code = (c: string) => expect.objectContaining({ code: c });

beforeEach(async () => {
  await prisma.user.deleteMany();
  user = (await prisma.user.create({ data: { email: 'a@example.com', name: 'A', password: 'x' } })).id;
  other = (await prisma.user.create({ data: { email: 'b@example.com', name: 'B', password: 'x' } })).id;
  for (const [k, type, balance, userId] of [
    ['bank', 'BANK', 1000, user], ['cash', 'CASH', 500, user], ['save', 'SAVINGS', 0, user],
    ['card', 'CREDIT', -200, user], ['foreign', 'BANK', 1000, other]
  ] as const) ids[k] = (await prisma.account.create({ data: { name: k, type, balance, userId } })).id;
});
afterAll(() => prisma.$disconnect());

describe('create, edit and delete', () => {
  const cases = [
    ['INCOME', {}, { bank: 1100 }],
    ['EXPENSE', {}, { bank: 900 }],
    ['TRANSFER', { to: 'cash', transferFee: 15 }, { bank: 885, cash: 600 }],
    ['SAVINGS', { to: 'save' }, { bank: 900, save: 100 }]
  ] as const;
  it.each(cases)('%s applies, then delete restores', async (type, extra: any, after) => {
    const { transaction } = await createEntry(prisma, user, entry({ type, transferFee: extra.transferFee ?? 0, toAccountId: extra.to ? ids[extra.to] : null }), null);
    for (const [k, v] of Object.entries(after)) expect(await bal(k)).toBe(v);
    await deleteEntries(prisma, user, [transaction.id]);
    expect(await bal('bank')).toBe(1000); expect(await bal('cash')).toBe(500); expect(await bal('save')).toBe(0);
  });
  it('edits amount, account, fee and destination', async () => {
    const { transaction: t } = await createEntry(prisma, user, entry({ type: 'TRANSFER', toAccountId: ids['cash'], transferFee: 10 }), null);
    await updateEntry(prisma, user, t.id, { amount: 200, transferFee: 20, toAccountId: ids['save'] });
    expect([await bal('bank'), await bal('cash'), await bal('save')]).toEqual([780, 500, 200]);
    const e = (await createEntry(prisma, user, entry({}), null)).transaction;
    await updateEntry(prisma, user, e.id, { accountId: ids['card'] });
    expect([await bal('bank'), await bal('card')]).toEqual([780, -300]);
  });
  it('a title-only edit moves no money, even on an archived account', async () => {
    const { transaction: t } = await createEntry(prisma, user, entry({ amount: 1000 }), null);
    await prisma.account.update({ where: { id: ids['bank'] }, data: { archivedAt: new Date() } });
    expect((await updateEntry(prisma, user, t.id, { description: 'New', amount: 1000 })).description).toBe('New');
    await expect(updateEntry(prisma, user, t.id, { amount: 5 })).rejects.toEqual(code('ACCOUNT_ARCHIVED'));
    await expect(deleteEntries(prisma, user, [t.id])).rejects.toEqual(code('ACCOUNT_ARCHIVED'));
    await expect(createEntry(prisma, user, entry({}), null)).rejects.toEqual(code('ACCOUNT_ARCHIVED'));
  });
});

describe('overdraft', () => {
  it('blocks create, edit and delete below zero and changes nothing', async () => {
    await expect(createEntry(prisma, user, entry({ amount: 1000.01 }), null)).rejects.toEqual(code('INSUFFICIENT_BALANCE'));
    const inc = (await createEntry(prisma, user, entry({ type: 'INCOME', amount: 500 }), null)).transaction;
    const exp = (await createEntry(prisma, user, entry({ amount: 1200 }), null)).transaction;
    await expect(deleteEntries(prisma, user, [inc.id])).rejects.toEqual(code('INSUFFICIENT_BALANCE'));
    await expect(updateEntry(prisma, user, exp.id, { amount: 1500.01 })).rejects.toEqual(code('INSUFFICIENT_BALANCE'));
    expect(await bal('bank')).toBe(300); expect(await prisma.transaction.count()).toBe(2);
    await deleteEntries(prisma, user, [inc.id, exp.id]);
    expect(await bal('bank')).toBe(1000);
  });
  it('lets a card go further negative and lets a negative account improve', async () => {
    await createEntry(prisma, user, entry({ accountId: ids['card'], amount: 5000 }), null);
    expect(await bal('card')).toBe(-5200);
    const e = (await createEntry(prisma, user, entry({ amount: 1000 }), null)).transaction;
    await prisma.account.update({ where: { id: ids['bank'] }, data: { balance: -300 } });
    await updateEntry(prisma, user, e.id, { amount: 900 });
    expect(await bal('bank')).toBe(-200);
  });
});

describe('safety', () => {
  it('rejects other people\'s accounts and transactions', async () => {
    await expect(createEntry(prisma, user, entry({ accountId: ids['foreign'] }), null)).rejects.toEqual(code('ACCOUNT_NOT_FOUND'));
    const t = (await createEntry(prisma, user, entry({}), null)).transaction;
    await expect(updateEntry(prisma, user, t.id, { accountId: ids['foreign'] })).rejects.toEqual(code('ACCOUNT_NOT_FOUND'));
    await expect(updateEntry(prisma, other, t.id, { amount: 1 })).rejects.toEqual(code('NOT_FOUND'));
    expect(await deleteEntries(prisma, other, [t.id])).toEqual({ deletedIds: [], skippedIds: [t.id] });
    expect(await bal('bank')).toBe(900);
  });
  it('locks records whose account was deleted', async () => {
    const t = (await createEntry(prisma, user, entry({ type: 'SAVINGS', toAccountId: ids['save'] }), null)).transaction;
    await prisma.account.delete({ where: { id: ids['save'] } });
    await expect(deleteEntries(prisma, user, [t.id])).rejects.toEqual(code('UNLINKED'));
    await expect(updateEntry(prisma, user, t.id, { amount: 1 })).rejects.toEqual(code('UNLINKED'));
    await updateEntry(prisma, user, t.id, { description: 'Still editable' });
    expect(await bal('bank')).toBe(900);
  });
  it('a repeated request saves once, one after another or at the same time', async () => {
    const a = await createEntry(prisma, user, entry({ amount: 600 }), 'req-1');
    const b = await createEntry(prisma, user, entry({ amount: 600 }), 'req-1');
    expect([a.created, b.created, a.transaction.id === b.transaction.id]).toEqual([true, false, true]);
    const many = await Promise.all(Array.from({ length: 5 }, () => createEntry(prisma, user, entry({ amount: 300 }), 'req-2')));
    expect(many.filter(r => r.created)).toHaveLength(1);
    expect(await bal('bank')).toBe(100);
  });
  it('simultaneous spending cannot overdraw', async () => {
    const r = await Promise.allSettled(Array.from({ length: 6 }, () => createEntry(prisma, user, entry({ amount: 400 }), null)));
    expect(r.filter(x => x.status === 'fulfilled')).toHaveLength(2);
    expect(await bal('bank')).toBe(200);
  });
  it('opposite transfers and repeated deletes at the same time stay correct', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => createEntry(prisma, user, entry({
      type: 'TRANSFER', amount: 10, accountId: ids[i % 2 ? 'bank' : 'cash'], toAccountId: ids[i % 2 ? 'cash' : 'bank'] }), null)));
    expect([await bal('bank'), await bal('cash')]).toEqual([1000, 500]);
    const t = (await createEntry(prisma, user, entry({}), null)).transaction;
    await Promise.all([1, 2, 3].map(() => deleteEntries(prisma, user, [t.id])));
    expect(await bal('bank')).toBe(1000);
  });
  it('centavos stay exact', async () => {
    for (let i = 0; i < 10; i++) await createEntry(prisma, user, entry({ type: 'INCOME', accountId: ids['save'], amount: 0.1 }), null);
    expect(await bal('save')).toBe(1);
  });
});
```
