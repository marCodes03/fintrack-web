import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser, makeAccount, CSRF_HEADERS } from './helpers';

describe('plan activation and archived accounts', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  const activate = (cookie: string, planId: string, accountId: string) =>
    request(app).post(`/api/budget-plans/${planId}/implement`).set('Cookie', cookie).set(CSRF_HEADERS)
      .send({ startDate: '2026-12-01', endDate: '2026-12-31', accountId });

  it('answers 409 ACCOUNT_ARCHIVED when the default account in the request is archived', async () => {
    const user = await makeUser();
    const bank = await makeAccount(user.id, { name: 'Old Bank', balance: 1000 });
    const plan = await prisma.budgetPlan.create({
      data: { userId: user.id, name: 'Plan', timeframe: '{}', items: { create: [{ type: 'EXPENSE', categoryName: 'Food', amount: 100 }] } },
    });
    await prisma.account.update({ where: { id: bank.id }, data: { archivedAt: new Date() } });
    const res = await activate(user.cookie, plan.id, bank.id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ACCOUNT_ARCHIVED');
    expect(await prisma.transaction.count()).toBe(0);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: bank.id } })).balance).toBe(1000);
  });

  it("answers 400 PLAN_ACCOUNT_UNAVAILABLE naming the item when an item's own account is archived", async () => {
    const user = await makeUser();
    const bank = await makeAccount(user.id, { name: 'Bank', balance: 1000 });
    const old = await makeAccount(user.id, { name: 'Old Wallet', balance: 500 });
    const plan = await prisma.budgetPlan.create({
      data: { userId: user.id, name: 'Plan', timeframe: '{}', items: { create: [
        { type: 'EXPENSE', categoryName: 'Food', amount: 100 },
        { type: 'EXPENSE', categoryName: 'Pocket money', amount: 50, accountId: old.id },
      ] } },
    });
    await prisma.account.update({ where: { id: old.id }, data: { archivedAt: new Date() } });
    const res = await activate(user.cookie, plan.id, bank.id);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PLAN_ACCOUNT_UNAVAILABLE');
    expect(res.body.message).toBe('Choose an account for "Pocket money" in this plan, then activate it again.');
    expect(await prisma.transaction.count()).toBe(0);
    expect(await prisma.budgetPlanActivation.count()).toBe(0);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: bank.id } })).balance).toBe(1000);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: old.id } })).balance).toBe(500);
    expect((await prisma.budgetPlan.findUniqueOrThrow({ where: { id: plan.id } })).isActive).toBe(false);
  });
});
