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
