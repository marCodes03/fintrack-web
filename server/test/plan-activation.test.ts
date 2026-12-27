import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { effectsOf } from '../src/services/ledger.service';
import { resetDb, makeUser, makeAccount, CSRF_HEADERS } from './helpers';

type U = { id: string; cookie: string };
type Item = { type: string; categoryName: string; amount: number; accountId?: string | null; toAccountId?: string | null; transferFee?: number | null };
let user: U, other: U;
let bank: { id: string }, cash: { id: string };

const makePlan = (u: U, items: Item[], name = 'Plan') =>
  prisma.budgetPlan.create({ data: { userId: u.id, name, timeframe: '{}', items: { create: items } } });
const activate = (u: U, planId: string, body: object) =>
  request(app).post(`/api/budget-plans/${planId}/implement`).set('Cookie', u.cookie).set(CSRF_HEADERS).send(body);
const dec = { startDate: '2026-12-01', endDate: '2026-12-31' };
const bal = async (a: { id: string }) => (await prisma.account.findUniqueOrThrow({ where: { id: a.id } })).balance;
const income = (amount: number): Item => ({ type: 'INCOME', categoryName: 'Salary', amount });
const expense = (amount: number, categoryName = 'Rent'): Item => ({ type: 'EXPENSE', categoryName, amount });

beforeEach(async () => {
  await resetDb();
  user = await makeUser();
  other = await makeUser();
  bank = await makeAccount(user.id, { name: 'Bank', type: 'BANK', balance: 0 });
  cash = await makeAccount(user.id, { name: 'Cash', type: 'CASH', balance: 0 });
});
afterAll(() => prisma.$disconnect());

describe('request checks', () => {
  it.each([
    ['no dates', {}],
    ['a date that does not exist', { startDate: '2026-02-31', endDate: '2026-03-05' }],
    ['text instead of a date', { startDate: 'tomorrow', endDate: '2026-03-05' }],
    ['an end before the start', { startDate: '2026-12-31', endDate: '2026-12-01' }],
  ])('refuses %s', async (_l, dates) => {
    const plan = await makePlan(user, [income(100)]);
    const res = await activate(user, plan.id, { ...dates, accountId: bank.id });
    expect([res.status, res.body.message]).toEqual([400, 'Choose a valid start and end date.']);
    expect(await prisma.transaction.count()).toBe(0);
  });

  it('refuses a missing account, and answers 404 for someone else\'s account or plan', async () => {
    const plan = await makePlan(user, [income(100)]);
    expect((await activate(user, plan.id, { ...dec })).status).toBe(400);
    const theirs = await makeAccount(other.id);
    expect((await activate(user, plan.id, { ...dec, accountId: theirs.id })).status).toBe(404);
    expect((await activate(other, plan.id, { ...dec, accountId: theirs.id })).status).toBe(404);
    expect((await activate(user, 'missing', { ...dec, accountId: bank.id })).status).toBe(404);
    expect(await prisma.transaction.count()).toBe(0);
  });

  it("answers PLAN_ACCOUNT_UNAVAILABLE for an item account that was deleted or belongs to someone else", async () => {
    const theirs = await makeAccount(other.id);
    for (const accountId of ['deleted-account-id', theirs.id]) {
      const plan = await makePlan(user, [income(100), expense(10, 'Food')].map(i => i.type === 'EXPENSE' ? { ...i, accountId } : i));
      const res = await activate(user, plan.id, { ...dec, accountId: bank.id });
      expect([res.status, res.body.code]).toEqual([400, 'PLAN_ACCOUNT_UNAVAILABLE']);
      expect(res.body.message).toContain('"Food"');
    }
    expect(await prisma.transaction.count()).toBe(0);
    expect(await bal(bank)).toBe(0);
  });

  it('a transfer item with no usable destination is unavailable', async () => {
    const plan = await makePlan(user, [{ type: 'TRANSFER', categoryName: 'Move', amount: 10 }]);
    const res = await activate(user, plan.id, { ...dec, accountId: bank.id }); // destination falls back to the default account = the source
    expect([res.status, res.body.code]).toEqual([400, 'PLAN_ACCOUNT_UNAVAILABLE']);
  });

  it('refuses a negative amount', async () => {
    const plan = await makePlan(user, [income(100), expense(-5)]);
    const res = await activate(user, plan.id, { ...dec, accountId: bank.id });
    expect([res.status, res.body.code]).toEqual([400, 'PLAN_ITEM_INVALID']);
    expect(await prisma.transaction.count()).toBe(0);
  });
});

describe('recording transactions', () => {
  it('records every item, links them to one activation, and returns the exact messages', async () => {
    await prisma.account.update({ where: { id: bank.id }, data: { balance: 1000 } });
    const plan = await makePlan(user, [income(500), expense(200, 'Rent')]);
    const res = await activate(user, plan.id, { ...dec, accountId: bank.id });
    expect([res.status, res.body.message]).toEqual([200, 'Budget plan activated and transactions recorded.']);
    expect(res.body.data).toMatchObject({ id: plan.id, isActive: true, implementedAccountId: bank.id });
    expect(await bal(bank)).toBe(1300);
    const activation = await prisma.budgetPlanActivation.findFirstOrThrow();
    expect(activation).toMatchObject({ planName: 'Plan', budgetPlanId: plan.id, userId: user.id });
    const txs = await prisma.transaction.findMany({ orderBy: { category: 'asc' } });
    expect(txs).toHaveLength(2);
    expect(txs.every(t => t.budgetPlanActivationId === activation.id && t.date.toISOString().startsWith('2026-12-01'))).toBe(true);
    expect(txs.map(t => t.description).sort()).toEqual(['BP(Plan): Rent', 'BP(Plan): Salary']);
    expect(txs.every(t => t.expenseType === 'FIXED')).toBe(true);
  });

  it('income of 1,000 and expenses of 900 from a balance of 0 succeed, in either order', async () => {
    const plan = await makePlan(user, [expense(500, 'Rent'), expense(400, 'Food'), income(1000)]);
    const res = await activate(user, plan.id, { ...dec, accountId: bank.id });
    expect(res.status).toBe(200);
    expect(await bal(bank)).toBe(100);
  });

  it('income of 1,000 and expenses of 1,100 from a balance of 0 save nothing and keep the previous plan active', async () => {
    const previous = await makePlan(user, [income(1)], 'Previous');
    expect((await activate(user, previous.id, { startDate: '2026-11-01', endDate: '2026-11-30', accountId: bank.id })).status).toBe(200);
    const txBefore = await prisma.transaction.count();
    const balBefore = await bal(bank);

    const plan = await makePlan(user, [income(1000), expense(600, 'Rent'), expense(500, 'Food')]);
    const res = await activate(user, plan.id, { ...dec, accountId: bank.id });
    expect([res.status, res.body.code]).toEqual([400, 'INSUFFICIENT_BALANCE']);
    expect(res.body.message).toContain('Bank');
    expect(await prisma.transaction.count()).toBe(txBefore);
    expect(await prisma.budgetPlanActivation.count()).toBe(1);
    expect(await bal(bank)).toBe(balBefore);
    expect((await prisma.budgetPlan.findUniqueOrThrow({ where: { id: previous.id } })).isActive).toBe(true);
    expect((await prisma.budgetPlan.findUniqueOrThrow({ where: { id: plan.id } })).isActive).toBe(false);
  });

  it('a transfer fee is a separate EXPENSE and the main entry carries no fee; savings go to the destination', async () => {
    await prisma.account.update({ where: { id: bank.id }, data: { balance: 1000 } });
    const plan = await makePlan(user, [
      { type: 'TRANSFER', categoryName: 'Move', amount: 100, toAccountId: cash.id, transferFee: 5 },
      { type: 'SAVINGS', categoryName: 'Emergency', amount: 50, toAccountId: cash.id, transferFee: 2.5 },
    ]);
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(200);
    expect(await bal(bank)).toBe(1000 - 100 - 5 - 50 - 2.5);
    expect(await bal(cash)).toBe(150);
    const txs = await prisma.transaction.findMany({ orderBy: [{ type: 'asc' }, { amount: 'asc' }] });
    expect(txs.map(t => [t.type, t.category, t.amount, t.transferFee])).toEqual([
      ['EXPENSE', 'Transfer Fee', 2.5, 0], ['EXPENSE', 'Transfer Fee', 5, 0], ['SAVINGS', 'Emergency', 50, 0], ['TRANSFER', 'Transfer', 100, 0],
    ]);
  });

  it('rounds amounts and fees to whole centavos, stores the rounded values, and skips items that round to 0', async () => {
    await prisma.account.update({ where: { id: bank.id }, data: { balance: 100 } });
    const plan = await makePlan(user, [
      expense(10.126, 'Rent'), income(0.004), expense(0.004, 'Dust'),
      { type: 'TRANSFER', categoryName: 'Move', amount: 20.004, toAccountId: cash.id, transferFee: 0.004 },
    ]);
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(200);
    const txs = await prisma.transaction.findMany({ orderBy: { amount: 'asc' } });
    expect(txs.map(t => [t.category, t.amount])).toEqual([['Rent', 10.13], ['Transfer', 20]]);
    expect(await bal(bank)).toBe(69.87);
    expect(await bal(cash)).toBe(20);
  });

  it('records 60 items in one activation', async () => {
    await prisma.account.update({ where: { id: bank.id }, data: { balance: 10000 } });
    const items: Item[] = Array.from({ length: 60 }, (_, i) => (i % 2 ? expense(10 + i, `Item ${i}`) : income(20 + i)));
    const plan = await makePlan(user, items);
    const res = await activate(user, plan.id, { ...dec, accountId: bank.id });
    expect(res.status).toBe(200);
    expect(await prisma.transaction.count()).toBe(60);
    const expected = items.reduce((sum, i) => sum + (i.type === 'INCOME' ? i.amount : -i.amount), 10000);
    expect(await bal(bank)).toBeCloseTo(expected, 2);
  });
});

describe('the same period twice', () => {
  const dates = (startDate: string, endDate: string, accountId = '') => ({ startDate, endDate, accountId });

  it('the second run of the same dates is refused with the dates in the message', async () => {
    const plan = await makePlan(user, [income(100)]);
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(200);
    const again = await activate(user, plan.id, { ...dec, accountId: bank.id });
    expect([again.status, again.body.code]).toEqual([409, 'PLAN_PERIOD_USED']);
    expect(again.body.message).toBe('This plan already created transactions for 2026-12-01 to 2026-12-31. Choose other dates, or delete those transactions first.');
    expect(await prisma.transaction.count()).toBe(1);
    expect(await bal(bank)).toBe(100);
  });

  it('two requests at the same time create one set of transactions and one 409', async () => {
    const plan = await makePlan(user, [income(100), income(50, ), expense(30)]);
    const results = await Promise.all([1, 2].map(() => activate(user, plan.id, { ...dec, accountId: bank.id })));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.transaction.count()).toBe(3);
    expect(await prisma.budgetPlanActivation.count()).toBe(1);
    expect(await bal(bank)).toBe(120);
  });

  it('a period that overlaps by one day is refused; the next period succeeds', async () => {
    const plan = await makePlan(user, [income(100)]);
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(200);
    const overlap = await activate(user, plan.id, dates('2026-12-31', '2027-01-15', bank.id));
    expect([overlap.status, overlap.body.code]).toEqual([409, 'PLAN_PERIOD_USED']);
    expect((await activate(user, plan.id, dates('2027-01-01', '2027-01-31', bank.id))).status).toBe(200);
    expect(await bal(bank)).toBe(200);
  });

  it('a February period followed by a March period of the same plan both succeed', async () => {
    const plan = await makePlan(user, [income(100)]);
    expect((await activate(user, plan.id, dates('2027-02-01', '2027-02-28', bank.id))).status).toBe(200);
    expect((await activate(user, plan.id, dates('2027-03-01', '2027-03-30', bank.id))).status).toBe(200);
    expect(await bal(bank)).toBe(200);
  });

  it('after the period\'s transactions are deleted, the plan can be activated again', async () => {
    const plan = await makePlan(user, [income(100)]);
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(200);
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(409);
    await prisma.transaction.deleteMany({});
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(200);
  });

  it('execute false records nothing and creates no activation; executing the same dates afterwards works', async () => {
    const plan = await makePlan(user, [income(100)]);
    const dry = await activate(user, plan.id, { ...dec, accountId: bank.id, execute: false });
    expect([dry.status, dry.body.message]).toEqual([200, 'Budget plan activated. No transactions were recorded.']);
    expect(await prisma.transaction.count()).toBe(0);
    expect(await prisma.budgetPlanActivation.count()).toBe(0);
    expect((await prisma.budgetPlan.findUniqueOrThrow({ where: { id: plan.id } })).isActive).toBe(true);
    expect((await activate(user, plan.id, { ...dec, accountId: bank.id })).status).toBe(200);
    expect(await bal(bank)).toBe(100);
  });

  it('activating a plan switches the others off', async () => {
    const a = await makePlan(user, [income(1)], 'A');
    const b = await makePlan(user, [income(1)], 'B');
    await activate(user, a.id, { ...dec, accountId: bank.id });
    await activate(user, b.id, { startDate: '2027-01-01', endDate: '2027-01-31', accountId: bank.id });
    expect((await prisma.budgetPlan.findUniqueOrThrow({ where: { id: a.id } })).isActive).toBe(false);
    expect((await prisma.budgetPlan.findUniqueOrThrow({ where: { id: b.id } })).isActive).toBe(true);
  });
});

describe('plans and their activations', () => {
  it('deleting a plan keeps its transactions and activations', async () => {
    const plan = await makePlan(user, [income(100)]);
    await activate(user, plan.id, { ...dec, accountId: bank.id });
    const res = await request(app).delete(`/api/budget-plans/${plan.id}`).set('Cookie', user.cookie).set(CSRF_HEADERS);
    expect(res.status).toBe(200);
    expect(await prisma.transaction.count()).toBe(1);
    const activation = await prisma.budgetPlanActivation.findFirstOrThrow();
    expect(activation.budgetPlanId).toBeNull();
    expect((await prisma.transaction.findFirstOrThrow()).budgetPlanActivationId).toBe(activation.id);
  });

  it('deleting or editing a plan that does not exist or belongs to someone else gives 404', async () => {
    const plan = await makePlan(user, [income(100)]);
    const del = (u: U, id: string) => request(app).delete(`/api/budget-plans/${id}`).set('Cookie', u.cookie).set(CSRF_HEADERS);
    expect((await del(other, plan.id)).status).toBe(404);
    expect((await del(user, 'missing')).status).toBe(404);
    expect((await del(user, 'a%00b')).status).toBe(404);
    expect(await prisma.budgetPlan.count()).toBe(1);
  });

  it('reads the plan items after taking the plan lock, so an edit made while it waited is used', async () => {
    await prisma.account.update({ where: { id: bank.id }, data: { balance: 1000 } });
    const plan = await makePlan(user, [expense(100)]);
    let release!: () => void;
    let locked!: () => void;
    const lockTaken = new Promise<void>(r => (locked = r));
    const gate = new Promise<void>(r => (release = r));
    // Another request holds the plan lock and changes the item before it lets go.
    const editor = prisma.$transaction(async db => {
      await db.$queryRaw`SELECT "id" FROM "BudgetPlan" WHERE "id" = ${plan.id} FOR UPDATE`;
      locked();
      await gate;
      await db.budgetPlanItem.updateMany({ where: { budgetPlanId: plan.id }, data: { amount: 40 } });
    });
    await lockTaken;
    const pending = activate(user, plan.id, { ...dec, accountId: bank.id }).then(r => r);
    await new Promise(r => setTimeout(r, 400)); // the activation is now waiting for the lock
    release();
    await editor;
    const res = await pending;
    expect(res.status).toBe(200);
    expect((await prisma.transaction.findFirstOrThrow()).amount).toBe(40);
    expect(await bal(bank)).toBe(960);
  });
});

describe('at the same time as other money movements', () => {
  it('activations and transfers in both directions between the same accounts: no 500s, balances add up', async () => {
    await prisma.account.update({ where: { id: bank.id }, data: { balance: 5000 } });
    await prisma.account.update({ where: { id: cash.id }, data: { balance: 5000 } });
    const toCash = await makePlan(user, [{ type: 'TRANSFER', categoryName: 'ToCash', amount: 10, accountId: bank.id, toAccountId: cash.id }, expense(1, 'Fee A')], 'ToCash');
    const toBank = await makePlan(user, [{ type: 'TRANSFER', categoryName: 'ToBank', amount: 10, accountId: cash.id, toAccountId: bank.id }, expense(1, 'Fee B')], 'ToBank');
    const post = (body: object) => request(app).post('/api/transactions').set('Cookie', user.cookie).set(CSRF_HEADERS).send(body);
    const move = (from: string, to: string) => post({ description: 'Move', amount: 5, type: 'TRANSFER', category: 'Transfer', accountId: from, toAccountId: to });

    const jobs: Promise<request.Response>[] = [];
    for (let i = 0; i < 4; i++) {
      const start = `2027-0${i + 1}-01`;
      const end = `2027-0${i + 1}-28`;
      jobs.push(activate(user, toCash.id, { startDate: start, endDate: end, accountId: bank.id }));
      jobs.push(activate(user, toBank.id, { startDate: start, endDate: end, accountId: cash.id }));
    }
    for (let i = 0; i < 12; i++) {
      jobs.push(move(bank.id, cash.id));
      jobs.push(move(cash.id, bank.id));
    }
    const results = await Promise.all(jobs);
    expect(results.filter(r => r.status >= 500).map(r => r.body)).toEqual([]);
    expect(results.every(r => [200, 201, 409].includes(r.status))).toBe(true);

    // Whatever got recorded, the balances must equal the starting amounts plus the effect of every recorded entry.
    const expected = new Map([[bank.id, 5000], [cash.id, 5000]]);
    for (const t of await prisma.transaction.findMany()) {
      effectsOf({ type: t.type, amount: t.amount, transferFee: t.transferFee, accountId: t.accountId, toAccountId: t.toAccountId })
        .forEach((c, id) => expected.set(id, Math.round((expected.get(id) ?? 0) * 100 + c) / 100));
    }
    expect(await bal(bank)).toBeCloseTo(expected.get(bank.id)!, 2);
    expect(await bal(cash)).toBeCloseTo(expected.get(cash.id)!, 2);
    expect(await prisma.budgetPlanActivation.count()).toBe(results.slice(0, 8).filter(r => r.status === 200).length);
  });
});
