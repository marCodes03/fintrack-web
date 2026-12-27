import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser, makeAccount, CSRF_HEADERS } from './helpers';

type U = { id: string; cookie: string };
let user: U, other: U;

const post = (body: object) => request(app).post('/api/budget-plans').set('Cookie', user.cookie).set(CSRF_HEADERS).send(body);
const put = (id: string, body: object) => request(app).put(`/api/budget-plans/${id}`).set('Cookie', user.cookie).set(CSRF_HEADERS).send(body);
const item = (o: object = {}) => ({ type: 'EXPENSE', categoryName: 'Rent', amount: 100, ...o });
const valid = (o: object = {}) => ({ name: 'My plan', timeframe: JSON.stringify({ recurrence: 'MONTHLY' }), items: [item()], ...o });

beforeEach(async () => {
  await resetDb();
  user = await makeUser();
  other = await makeUser();
});
afterAll(() => prisma.$disconnect());

describe.each([['POST', (b: object) => post(b)], ['PUT', async (b: object) => {
  const plan = await prisma.budgetPlan.create({ data: { userId: user.id, name: 'Old', timeframe: '{}', items: { create: [{ type: 'EXPENSE', categoryName: 'Food', amount: 5 }] } } });
  return put(plan.id, b);
}]] as const)('%s /budget-plans checks', (_m, send) => {
  it.each([
    ['a blank name', { name: '   ' }, 'Enter a plan name of 1 to 100 characters.'],
    ['a name over 100 characters', { name: 'x'.repeat(101) }, 'Enter a plan name of 1 to 100 characters.'],
    ['a name with a NUL character', { name: 'a\u0000b' }, 'Enter a plan name of 1 to 100 characters.'],
    ['a timeframe that is not JSON', { timeframe: 'monthly' }, 'The plan timeframe is not valid.'],
    ['a timeframe that is JSON but not an object', { timeframe: '5' }, 'The plan timeframe is not valid.'],
    ['an item type that does not exist', { items: [item({ type: 'GIFT' })] }, 'Item 1: choose Income, Expense, Savings or Transfer.'],
    ['an item with no category', { items: [item(), item({ categoryName: '  ' })] }, 'Item 2: choose a category.'],
    ['an amount of "12abc"', { items: [item({ amount: '12abc' })] }, 'Item 1: enter an amount of 0 or more, with up to 2 decimals.'],
    ['a negative amount', { items: [item({ amount: -1 })] }, 'Item 1: enter an amount of 0 or more, with up to 2 decimals.'],
    ['an amount with 3 decimals', { items: [item({ amount: 10.005 })] }, 'Item 1: enter an amount of 0 or more, with up to 2 decimals.'],
    ['an amount that is missing', { items: [item({ amount: undefined })] }, 'Item 1: enter an amount of 0 or more, with up to 2 decimals.'],
    ['a fee with 3 decimals', { items: [item({ type: 'TRANSFER', transferFee: 1.005 })] }, 'Item 1: enter a fee of 0 or more, with up to 2 decimals.'],
    ['a fee that is negative', { items: [item({ type: 'TRANSFER', transferFee: -2 })] }, 'Item 1: enter a fee of 0 or more, with up to 2 decimals.'],
    ['a timeframe label that is not text', { timeframe: JSON.stringify({ details: { label: 5 } }) }, 'The plan timeframe is not valid.'],
    ['a timeframe label with a NUL written as \\u0000', { timeframe: '{"details":{"label":"a\\u0000b"}}' }, 'The plan timeframe is not valid.'],
    ['items that are not a list', { items: 'rent' }, 'The plan items are not valid.'],
  ])('refuses %s', async (_l, patch: any, message) => {
    const res = await send(valid(patch));
    expect([res.status, res.body.message]).toEqual([400, message]);
  });
});

describe('deactivate', () => {
  it('a NUL character in the plan id answers 404, not 500', async () => {
    const res = await request(app).put('/api/budget-plans/ab%00cd/deactivate').set('Cookie', user.cookie).set(CSRF_HEADERS);
    expect([res.status, res.body.message]).toEqual([404, 'Budget plan not found']);
  });
});

describe('what is saved', () => {
  it('a normal label and a plan with no label are saved', async () => {
    expect((await post(valid({ timeframe: JSON.stringify({ details: { label: 'Day 1 - Day 15', startDay: 1, endDay: 15 } }) }))).status).toBe(201);
    expect((await post(valid({ timeframe: JSON.stringify({ details: { startDay: 1, endDay: 15 } }) }))).status).toBe(201);
  });

  it('saves a valid plan with amounts of 0 and blank accounts, trimming the name', async () => {
    const res = await post(valid({ name: '  My plan  ', items: [item({ amount: 0 }), item({ type: 'INCOME', categoryName: 'Pay', amount: '1500.50', accountId: '', transferFee: null })] }));
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe('My plan');
    expect(res.body.data.items.map((i: any) => i.amount).sort((a: number, b: number) => a - b)).toEqual([0, 1500.5]);
  });

  it('an update with only a name keeps the items', async () => {
    const plan = await prisma.budgetPlan.create({ data: { userId: user.id, name: 'Old', timeframe: '{}', items: { create: [{ type: 'EXPENSE', categoryName: 'Food', amount: 5 }] } } });
    expect((await put(plan.id, { name: 'New' })).status).toBe(200);
    expect(await prisma.budgetPlanItem.count({ where: { budgetPlanId: plan.id } })).toBe(1);
    expect((await prisma.budgetPlan.findUniqueOrThrow({ where: { id: plan.id } })).name).toBe('New');
  });

  it("refuses an item account that belongs to someone else, and accepts the user's own (even archived)", async () => {
    const theirs = await makeAccount(other.id);
    const mine = await makeAccount(user.id);
    const archived = await makeAccount(user.id, { name: 'Old' });
    await prisma.account.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    const bad = await post(valid({ items: [item({ accountId: theirs.id })] }));
    expect([bad.status, bad.body.message]).toEqual([404, 'Account not found.']);
    const badTo = await post(valid({ items: [item({ type: 'TRANSFER', accountId: mine.id, toAccountId: theirs.id })] }));
    expect(badTo.status).toBe(404);
    expect(await prisma.budgetPlan.count()).toBe(0);
    expect((await post(valid({ items: [item({ accountId: mine.id }), item({ accountId: archived.id })] }))).status).toBe(201);
  });
});
