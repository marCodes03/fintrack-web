import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser, makeAccount, CSRF_HEADERS } from './helpers';

describe('plan activation and archived accounts', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  it('answers 409 ACCOUNT_ARCHIVED when an account the plan would use is archived', async () => {
    const user = await makeUser();
    const bank = await makeAccount(user.id, { name: 'Old Bank', balance: 1000 });
    const plan = await prisma.budgetPlan.create({
      data: { userId: user.id, name: 'Plan', timeframe: '{}', items: { create: [{ type: 'EXPENSE', categoryName: 'Food', amount: 100, accountId: bank.id }] } },
    });
    await prisma.account.update({ where: { id: bank.id }, data: { archivedAt: new Date() } });
    const res = await request(app).post(`/api/budget-plans/${plan.id}/implement`).set('Cookie', user.cookie).set(CSRF_HEADERS)
      .send({ startDate: '2026-12-01', endDate: '2026-12-31', accountId: bank.id });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ACCOUNT_ARCHIVED');
    expect(await prisma.transaction.count()).toBe(0);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: bank.id } })).balance).toBe(1000);
  });
});
