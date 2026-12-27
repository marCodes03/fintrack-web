import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import { Prisma } from '@prisma/client';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser, CSRF_HEADERS } from './helpers';

const unreachable = () =>
  new Prisma.PrismaClientInitializationError("Can't reach database server at secret-host:5432", 'x', 'P1001');

type Call = { name: string; method: 'get' | 'post' | 'put' | 'delete'; url: string; body?: object; target: () => any; fn: string };

const refCalls = (slug: string, model: string): Call[] => [
  { name: `GET ${slug}`, method: 'get', url: `/api/refs/${slug}`, target: () => (prisma as any)[model], fn: 'findMany' },
  { name: `POST ${slug}`, method: 'post', url: `/api/refs/${slug}`, body: { name: 'New' }, target: () => (prisma as any)[model], fn: 'create' },
  { name: `PUT ${slug}`, method: 'put', url: `/api/refs/${slug}/x`, body: { name: 'New' }, target: () => (prisma as any)[model], fn: 'update' },
  { name: `DELETE ${slug}`, method: 'delete', url: `/api/refs/${slug}/x`, target: () => (prisma as any)[model], fn: 'findUnique' },
];

const validGroups = [{ name: 'Needs', percentage: 50, categories: ['Rent'] }, { name: 'Wants', percentage: 50, categories: [] }];

const calls: Call[] = [
  { name: 'GET accounts', method: 'get', url: '/api/accounts', target: () => prisma.account, fn: 'findMany' },
  { name: 'GET budget-plans', method: 'get', url: '/api/budget-plans', target: () => prisma.budgetPlan, fn: 'findMany' },
  { name: 'POST budget-plans', method: 'post', url: '/api/budget-plans', body: { name: 'P', timeframe: '{}' }, target: () => prisma.budgetPlan, fn: 'create' },
  { name: 'PUT budget-plans', method: 'put', url: '/api/budget-plans/x', body: { name: 'P' }, target: () => prisma, fn: '$transaction' },
  { name: 'DELETE budget-plan', method: 'delete', url: '/api/budget-plans/x', target: () => prisma, fn: '$transaction' },
  { name: 'deactivate plan', method: 'put', url: '/api/budget-plans/x/deactivate', target: () => prisma.budgetPlan, fn: 'findUnique' },
  { name: 'implement plan', method: 'post', url: '/api/budget-plans/x/implement', body: { startDate: '2026-01-01', endDate: '2026-01-31', accountId: 'a' }, target: () => prisma.account, fn: 'findFirst' },
  { name: 'GET budget-goals', method: 'get', url: '/api/budget-goals', target: () => prisma.budgetGoal, fn: 'findUnique' },
  { name: 'PUT budget-goals', method: 'put', url: '/api/budget-goals', body: { groups: validGroups }, target: () => prisma, fn: '$transaction' },
  { name: 'GET savings-goal', method: 'get', url: '/api/user/savings-goal', target: () => prisma.user, fn: 'findUnique' },
  { name: 'PUT savings-goal', method: 'put', url: '/api/user/savings-goal', body: { monthlySavingsGoal: 5000 }, target: () => prisma.user, fn: 'update' },
  ...refCalls('income-categories', 'refIncomeCategory'),
  ...refCalls('expense-categories', 'refExpenseCategory'),
  ...refCalls('saving-categories', 'refSavingCategory'),
  { name: 'GET account-types', method: 'get', url: '/api/refs/account-types', target: () => prisma.refAccountType, fn: 'findMany' },
];

describe('no false success', () => {
  let user: { id: string; cookie: string };

  beforeEach(async () => {
    await resetDb();
    const email = `admin-${Date.now()}@example.com`;
    user = await makeUser({ email });
    process.env['ADMIN_EMAILS'] = email;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete process.env['ADMIN_EMAILS'];
  });
  afterAll(() => prisma.$disconnect());

  const errors = [
    ['database unreachable', unreachable, 503],
    ['other database error', () => new Error('secret-host exploded'), 500],
  ] as const;

  for (const c of calls) {
    for (const [label, makeErr, status] of errors) {
      it(`${c.name}: ${label} in production is never a success`, async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.spyOn(c.target(), c.fn as any).mockRejectedValue(makeErr());
        let req = (request(app) as any)[c.method](c.url).set('Cookie', user.cookie).set(CSRF_HEADERS);
        if (c.body) req = req.send(c.body);
        const res = await req;
        expect(res.status).toBe(status);
        expect(res.body.success).toBe(false);
        expect(JSON.stringify(res.body)).not.toContain('secret-host');
      });
    }
  }

  it('GET recurrence-intervals returns the fixed list without touching the database', async () => {
    const res = await request(app).get('/api/refs/recurrence-intervals');
    expect(res.status).toBe(200);
    expect(res.body.data.map((i: any) => i.code)).toEqual(['NONE', 'DAILY', 'WEEKLY', 'BI_MONTHLY', 'MONTHLY', 'YEARLY']);
  });
});

describe('reference data write errors', () => {
  let user: { id: string; cookie: string };
  beforeEach(async () => {
    await resetDb();
    const email = `admin-${Date.now()}@example.com`;
    user = await makeUser({ email });
    process.env['ADMIN_EMAILS'] = email;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); delete process.env['ADMIN_EMAILS']; });

  it('returns 409 for a duplicate name', async () => {
    await prisma.refIncomeCategory.create({ data: { name: 'Salary' } });
    const res = await request(app).post('/api/refs/income-categories').set('Cookie', user.cookie).set(CSRF_HEADERS).send({ name: 'Salary' });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('That name is already used.');
  });

  it('returns 404 when updating a row that does not exist', async () => {
    const res = await request(app).put('/api/refs/income-categories/does-not-exist').set('Cookie', user.cookie).set(CSRF_HEADERS).send({ name: 'X' });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Not found.');
  });
});

describe('PUT /api/budget-goals', () => {
  let user: { id: string; cookie: string };
  const put = (groups: unknown) =>
    request(app).put('/api/budget-goals').set('Cookie', user.cookie).set(CSRF_HEADERS).send({ groups });

  beforeEach(async () => {
    await resetDb();
    user = await makeUser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('answers 400, not 500, when the request has no body', async () => {
    const res = await request(app).put('/api/budget-goals').set('Cookie', user.cookie).set(CSRF_HEADERS);
    expect(res.status).toBe(400);
  });

  it('rejects totals of 99 and 101', async () => {
    for (const total of [99, 101]) {
      const res = await put([{ name: 'A', percentage: total - 50, categories: [] }, { name: 'B', percentage: 50, categories: [] }]);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Your groups must add up to 100%.');
    }
  });

  it('accepts 33.33 + 33.33 + 33.34', async () => {
    const res = await put([
      { name: 'A', percentage: 33.33, categories: [] },
      { name: 'B', percentage: 33.33, categories: [] },
      { name: 'C', percentage: 33.34, categories: [] },
    ]);
    expect(res.status).toBe(200);
    expect(res.body.data.groups).toHaveLength(3);
  });

  it.each([
    ['not an array', 'nope'],
    ['empty', []],
    ['21 groups', Array.from({ length: 21 }, (_, i) => ({ name: `G${i}`, percentage: 100 / 21, categories: [] }))],
    ['blank name', [{ name: ' ', percentage: 100, categories: [] }]],
    ['percentage as text', [{ name: 'A', percentage: '100', categories: [] }]],
    ['negative percentage', [{ name: 'A', percentage: -1, categories: [] }, { name: 'B', percentage: 101, categories: [] }]],
    ['categories not text', [{ name: 'A', percentage: 100, categories: [1] }]],
  ])('rejects %s', async (_label, groups) => {
    const res = await put(groups);
    expect(res.status).toBe(400);
  });

  it('keeps the old groups when the second group insert fails', async () => {
    expect((await put(validGroups)).status).toBe(200);

    const original = prisma.$transaction.bind(prisma) as any;
    vi.spyOn(prisma, '$transaction').mockImplementation(((fn: any) =>
      original(async (tx: any) => {
        let n = 0;
        const groupModel = tx.budgetGoalGroup;
        const wrapped = new Proxy(tx, {
          get: (t, k) =>
            k === 'budgetGoalGroup'
              ? {
                  deleteMany: (a: any) => groupModel.deleteMany(a),
                  create: (a: any) => {
                    n += 1;
                    if (n === 2) throw new Error('second insert failed');
                    return groupModel.create(a);
                  },
                }
              : (t as any)[k],
        });
        return fn(wrapped);
      })) as any);

    const res = await put([
      { name: 'X', percentage: 40, categories: [] },
      { name: 'Y', percentage: 60, categories: [] },
    ]);
    expect(res.status).toBe(500);
    vi.restoreAllMocks();

    const goal = await prisma.budgetGoal.findUnique({ where: { userId: user.id }, include: { groups: true } });
    expect(goal?.groups.map(g => g.name).sort()).toEqual(['Needs', 'Wants']);
  });
});

describe('PUT /api/user/savings-goal', () => {
  let user: { id: string; cookie: string };
  beforeEach(async () => { await resetDb(); user = await makeUser(); });

  it.each([['text', 'abc'], ['negative', -5], ['missing', undefined], ['null', null], ['NaN as text', 'NaN']])(
    'rejects %s with a clear message',
    async (_l, value) => {
      const res = await request(app).put('/api/user/savings-goal').set('Cookie', user.cookie).set(CSRF_HEADERS).send({ monthlySavingsGoal: value });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Enter a goal of 0 or more.');
    },
  );

  it.each([['3 decimals', 100.456], ['tiny fraction', 0.001]])('refuses %s and saves nothing', async (_l, value) => {
    await prisma.user.update({ where: { id: user.id }, data: { monthlySavingsGoal: 700 } });
    const res = await request(app).put('/api/user/savings-goal').set('Cookie', user.cookie).set(CSRF_HEADERS).send({ monthlySavingsGoal: value });
    expect([res.status, res.body.message]).toEqual([400, 'Enter a goal of 0 or more, with up to 2 decimals.']);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).monthlySavingsGoal).toBe(700);
  });

  const putGoal = (body?: object) => {
    const r = request(app).put('/api/user/savings-goal').set('Cookie', user.cookie).set(CSRF_HEADERS);
    return body === undefined ? r : r.send(body);
  };

  it('a request with no body answers 400, not 500', async () => {
    const res = await putGoal();
    expect([res.status, res.body.message]).toEqual([400, 'Enter a goal of 0 or more.']);
  });

  it('a goal above 999,999,999.99 is refused with the maximum in the message, and the saved goal does not change', async () => {
    await prisma.user.update({ where: { id: user.id }, data: { monthlySavingsGoal: 700 } });
    const res = await putGoal({ monthlySavingsGoal: 1000000000 });
    expect([res.status, res.body.message]).toEqual([400, 'Enter a goal of 999,999,999.99 or less.']);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).monthlySavingsGoal).toBe(700);
  });

  it('a goal of exactly 999,999,999.99 is saved', async () => {
    const res = await putGoal({ monthlySavingsGoal: 999999999.99 });
    expect([res.status, res.body.monthlySavingsGoal]).toEqual([200, 999999999.99]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).monthlySavingsGoal).toBe(999999999.99);
  });

  it('a goal with 3 decimals still gets the decimals message', async () => {
    const res = await putGoal({ monthlySavingsGoal: 100.456 });
    expect([res.status, res.body.message]).toEqual([400, 'Enter a goal of 0 or more, with up to 2 decimals.']);
  });

  it('accepts 0 and a positive number', async () => {
    for (const v of [0, 2500.5]) {
      const res = await request(app).put('/api/user/savings-goal').set('Cookie', user.cookie).set(CSRF_HEADERS).send({ monthlySavingsGoal: v });
      expect(res.status).toBe(200);
      expect(res.body.monthlySavingsGoal).toBe(v);
    }
  });
});
