import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { LedgerError, MoneyEntry, applyLedgerChange } from '../services/ledger.service';

export interface BudgetPlanItemInput {
  type: string;
  categoryName: string;
  amount: number | string;
  accountId?: string | null;
  toAccountId?: string | null;
  transferFee?: number | string | null;
}

export interface BudgetPlanInput {
  name: string;
  timeframe: string;
  userId: string;
  items?: BudgetPlanItemInput[];
}

/**
 * Layer 3: Execution layer.
 * Contains only deterministic data fetching, insertion, updates, and validations.
 */

export async function getBudgetPlansFromDb(userId: string) {
  return await prisma.budgetPlan.findMany({
    where: { userId },
    include: { items: true },
    orderBy: { createdDate: 'desc' }
  });
}

export async function createBudgetPlanInDb(data: BudgetPlanInput, targetUserId: string) {
  const items = data.items || [];

  return await prisma.budgetPlan.create({
    data: {
      name: data.name,
      timeframe: data.timeframe,
      userId: targetUserId,
      items: {
        create: items.map((i) => ({
          type: i.type,
          categoryName: i.categoryName,
          amount: parseFloat(String(i.amount)) || 0,
          accountId: i.accountId || null,
          toAccountId: i.toAccountId || null,
          transferFee: i.transferFee ? parseFloat(String(i.transferFee)) : null
        }))
      }
    },
    include: { items: true }
  });
}

/** Returns null if the plan doesn't exist or isn't owned by userId. */
export async function updateBudgetPlanInDb(id: string, userId: string, data: Partial<BudgetPlanInput>) {
  return await prisma.$transaction(async (tx) => {
    // Lock the plan first, like an activation does, so it cannot change while it is being activated.
    if ((await lockPlans(tx, userId, [id])).length === 0) return null;
    const existing = await tx.budgetPlan.findUnique({ where: { id } });
    if (!existing || existing.userId !== userId) return null;

    if (data.items) {
      await tx.budgetPlanItem.deleteMany({ where: { budgetPlanId: id } });
    }

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.timeframe !== undefined) updateData.timeframe = data.timeframe;
    if (data.items) {
      updateData.items = {
        create: data.items.map((i) => ({
          type: i.type,
          categoryName: i.categoryName,
          amount: parseFloat(String(i.amount)) || 0,
          accountId: i.accountId || null,
          toAccountId: i.toAccountId || null,
          transferFee: i.transferFee ? parseFloat(String(i.transferFee)) : null
        }))
      };
    }

    return await tx.budgetPlan.update({
      where: { id },
      data: updateData,
      include: { items: true }
    });
  });
}

/** Locks plan rows (in id order, so two requests never wait on each other) and returns the IDs that exist for this user. */
export async function lockPlans(db: Prisma.TransactionClient, userId: string, ids?: string[]): Promise<string[]> {
  if (ids) {
    // Postgres refuses text with a NUL character: such an ID cannot exist.
    ids = ids.filter(i => !i.includes('\u0000'));
    if (ids.length === 0) return [];
  }
  const rows = ids
    ? await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "BudgetPlan" WHERE "userId" = ${userId} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`
    : await db.$queryRaw<{ id: string }[]>`SELECT "id" FROM "BudgetPlan" WHERE "userId" = ${userId} ORDER BY "id" FOR UPDATE`;
  return rows.map(r => r.id);
}

/** Deletes a plan after locking it. Returns false if it doesn't exist or isn't owned by userId. Its activations and transactions stay. */
export async function deleteBudgetPlanInDb(id: string, userId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    if ((await lockPlans(tx, userId, [id])).length === 0) return false;
    await tx.budgetPlan.delete({ where: { id } });
    return true;
  });
}

// ---------------------------------------------------------------------------------------------
// Plan activation

export interface PlanItemLike {
  type: string;
  categoryName: string;
  amount: number;
  accountId: string | null;
  toAccountId: string | null;
  transferFee: number | null;
}

/** One transaction a plan creates. Amounts are whole centavos. */
export interface PlanEntry extends MoneyEntry {
  description: string;
  category: string;
  expenseType: string | null;
}

const cents = (n: number): number => Math.round(n * 100);
const PLAN_TYPES = ['INCOME', 'EXPENSE', 'TRANSFER', 'SAVINGS'];

/** The period name used in transaction titles, taken from the plan's timeframe. */
export function periodLabel(planName: string, timeframe: string | null | undefined, startDate: Date, endDate: Date): string {
  let label = planName || `${startDate.toISOString().slice(0, 10)} - ${endDate.toISOString().slice(0, 10)}`;
  if (timeframe) {
    try {
      const parsed = JSON.parse(timeframe);
      if (parsed.details?.label) label = parsed.details.label;
      else if (parsed.details?.startDay && parsed.details?.endDay) label = `Day ${parsed.details.startDay} - Day ${parsed.details.endDay}`;
      else if (parsed.recurrence === 'BI_MONTHLY') label = 'Bi-Monthly';
      else if (parsed.recurrence === 'MONTHLY') label = 'Monthly (Day 1 - 30)';
      else if (parsed.recurrence === 'WEEKLY') label = 'Weekly';
      else if (parsed.recurrence === 'YEARLY') label = 'Yearly';
    } catch (_e) { /* keep the plan name */ }
  }
  return label;
}

/**
 * The full list of transactions a plan creates, built before anything is written.
 * Amounts and fees are rounded to whole centavos (old items may have more decimals). An item whose amount rounds to 0 is skipped.
 * A transfer fee stays a separate EXPENSE in category "Transfer Fee", with the main entry's own fee at 0.
 */
export function buildPlanEntries(
  items: PlanItemLike[], opts: { label: string; defaultAccountId: string; isUsable: (accountId: string) => boolean }
): PlanEntry[] {
  const entries: PlanEntry[] = [];
  const unavailable = (item: PlanItemLike) => new LedgerError(400, 'PLAN_ACCOUNT_UNAVAILABLE',
    `Choose an account for "${item.categoryName}" in this plan, then activate it again.`);

  for (const item of items) {
    if (!PLAN_TYPES.includes(item.type)) {
      throw new LedgerError(400, 'PLAN_ITEM_INVALID', `"${item.categoryName}" has an unknown type. Fix the plan, then activate it again.`);
    }
    if (item.amount < 0) {
      throw new LedgerError(400, 'PLAN_ITEM_INVALID', `The amount for "${item.categoryName}" must be 0 or more. Fix the plan, then activate it again.`);
    }
    const amountCents = cents(item.amount);
    if (amountCents === 0) continue;

    const moves = item.type === 'TRANSFER' || item.type === 'SAVINGS';
    const source = item.accountId || opts.defaultAccountId;
    const dest = moves ? (item.toAccountId || opts.defaultAccountId) : null;
    if (!opts.isUsable(source) || (dest !== null && (!opts.isUsable(dest) || dest === source))) throw unavailable(item);

    const description = `BP(${opts.label}): ${item.categoryName}`;
    const amount = amountCents / 100;
    entries.push({
      description, type: item.type, amount, transferFee: 0, accountId: source, toAccountId: dest,
      category: item.type === 'TRANSFER' ? 'Transfer' : item.categoryName,
      expenseType: moves ? null : 'FIXED'
    });

    const feeCents = moves && item.transferFee ? cents(item.transferFee) : 0;
    if (feeCents > 0) {
      entries.push({
        description: `BP(${opts.label}): Transfer Fee — ${item.categoryName}`, type: 'EXPENSE', amount: feeCents / 100, transferFee: 0,
        accountId: source, toAccountId: null, category: 'Transfer Fee', expenseType: 'FIXED'
      });
    }
  }
  return entries;
}

const day = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Activates a plan for a period and, unless `execute` is false, records its transactions.
 * Everything happens in one database transaction: any error saves nothing and leaves the previous plan active.
 */
export async function activateBudgetPlan(
  userId: string, planId: string,
  input: { startDate: Date; endDate: Date; accountId: string; execute: boolean }
) {
  const { startDate, endDate, accountId, execute } = input;

  const account = await prisma.account.findFirst({ where: { id: accountId, userId } });
  if (!account) throw new LedgerError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
  if (account.archivedAt) throw new LedgerError(409, 'ACCOUNT_ARCHIVED', `${account.name} is archived. Restore it first, then try again.`);

  return prisma.$transaction(async (db) => {
    // Lock all of the user's plans first (the same lock a plan edit or delete takes). Two activations queue here,
    // and everything below is read only after the lock, so the plan cannot change underneath it.
    if (!(await lockPlans(db, userId)).includes(planId)) throw new LedgerError(404, 'PLAN_NOT_FOUND', 'Budget plan not found.');
    const plan = await db.budgetPlan.findUnique({ where: { id: planId }, include: { items: true } });
    if (!plan) throw new LedgerError(404, 'PLAN_NOT_FOUND', 'Budget plan not found.');

    if (execute) {
      const used = await db.budgetPlanActivation.findFirst({
        where: { budgetPlanId: planId, startDate: { lte: endDate }, endDate: { gte: startDate }, transactions: { some: {} } }
      });
      if (used) {
        throw new LedgerError(409, 'PLAN_PERIOD_USED',
          `This plan already created transactions for ${day(used.startDate)} to ${day(used.endDate)}. Choose other dates, or delete those transactions first.`);
      }

      const ids = [...new Set(plan.items.flatMap(i => [i.accountId, i.toAccountId]).filter((x): x is string => !!x))];
      const usable = new Set((await db.account.findMany({ where: { userId, archivedAt: null, id: { in: ids } }, select: { id: true } })).map(a => a.id));
      usable.add(accountId);
      const entries = buildPlanEntries(plan.items, {
        label: periodLabel(plan.name, plan.timeframe, startDate, endDate), defaultAccountId: accountId, isUsable: id => usable.has(id)
      });

      if (entries.length > 0) {
        const activation = await db.budgetPlanActivation.create({
          data: { planName: plan.name, startDate, endDate, budgetPlanId: planId, userId }
        });
        // One call for the whole plan: planned income can pay for planned expenses, whatever their order.
        await applyLedgerChange(db, userId, [], entries);
        await db.transaction.createMany({
          data: entries.map(e => ({
            description: e.description, amount: e.amount, type: e.type, transferFee: 0, expenseType: e.expenseType, category: e.category,
            accountId: e.accountId, toAccountId: e.toAccountId, date: startDate, userId, budgetPlanActivationId: activation.id
          }))
        });
      }
    }

    await db.budgetPlan.updateMany({ where: { userId, NOT: { id: planId } }, data: { isActive: false } });
    return db.budgetPlan.update({
      where: { id: planId },
      data: { isActive: true, startDate, endDate, implementedAccountId: accountId },
      include: { items: true }
    });
  });
}
