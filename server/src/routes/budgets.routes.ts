import { Router, Request, Response } from 'express';
import { prisma } from '../prisma';
import {
  mockBudgetPlans,
  mockBudgetGoals,
  mockUsers,
  mockTransactions,
  mockAccounts,
  handleDbError
} from '../mockStore';
import { BudgetOrchestrator } from '../services/budget.orchestrator';
import { requireAuth } from '../middleware/auth.middleware';
import { canUseMockFallback } from '../utils/dbErrors';

const router = Router();

// GET /api/budget-plans
router.get('/budget-plans', requireAuth, async (req: Request, res: Response) => {
  try {
    const result = await BudgetOrchestrator.getBudgetPlans(req.userId as string);
    res.json(result);
  } catch (err) {
    return handleDbError(err, res, 'Failed to load budget plans');
  }
});

// POST /api/budget-plans
router.post('/budget-plans', requireAuth, async (req: Request, res: Response) => {
  const { name, timeframe, items } = req.body;
  if (!name || !timeframe) {
    res.status(400).json({ success: false, message: 'Name and timeframe are required.' });
    return;
  }
  try {
    const result = await BudgetOrchestrator.createBudgetPlan({ name, timeframe, userId: req.userId as string, items });
    res.status(201).json(result);
  } catch (err) {
    return handleDbError(err, res, 'Failed to save the budget plan');
  }
});

// PUT /api/budget-plans/:id
router.put('/budget-plans/:id', requireAuth, async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const { name, timeframe, items } = req.body;
  try {
    const result = await BudgetOrchestrator.updateBudgetPlan(id, req.userId as string, { name, timeframe, items });
    if (!result.success) {
      res.status(404).json(result);
      return;
    }
    res.json(result);
  } catch (err) {
    return handleDbError(err, res, 'Failed to update the budget plan');
  }
});

// DELETE /api/budget-plans/:id
router.delete('/budget-plans/:id', requireAuth, async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  try {
    const existing = await prisma.budgetPlan.findUnique({ where: { id } });
    if (!existing || existing.userId !== req.userId) {
      res.status(404).json({ success: false, message: 'Budget plan not found.' });
      return;
    }
    await prisma.budgetPlan.delete({ where: { id } });
    res.json({ success: true, message: 'Budget plan deleted.' });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to delete the budget plan');
    const idx = mockBudgetPlans.findIndex(p => p.id === id && p.userId === req.userId);
    if (idx === -1) {
      res.status(404).json({ success: false, message: 'Budget plan not found.' });
      return;
    }
    mockBudgetPlans.splice(idx, 1);
    res.json({ success: true, message: 'Budget plan deleted.' });
  }
});

// Budget Plan Deactivation
router.put('/budget-plans/:id/deactivate', requireAuth, async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  try {
    const existing = await prisma.budgetPlan.findUnique({ where: { id } });
    if (!existing || existing.userId !== req.userId) {
      res.status(404).json({ success: false, message: 'Budget plan not found' });
      return;
    }
    const plan = await prisma.budgetPlan.update({
      where: { id },
      data: { isActive: false }
    });
    res.json({ success: true, data: plan });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to deactivate the budget plan');
    const p = mockBudgetPlans.find(p => p.id === id && p.userId === req.userId);
    if (!p) {
      res.status(404).json({ success: false, message: 'Budget plan not found' });
      return;
    }
    p.isActive = false;
    res.json({ success: true, data: p });
  }
});

interface GoalGroupInput { name: string; percentage: number; categories: string[]; }

/** Returns an error message, or null when `groups` is a valid list of budget groups that adds up to 100%. */
function validateGoalGroups(groups: unknown): string | null {
  if (!Array.isArray(groups) || groups.length < 1 || groups.length > 20) {
    return 'Add between 1 and 20 groups.';
  }
  let total = 0;
  for (const g of groups) {
    if (!g || typeof g !== 'object') return 'Each group needs a name, a percentage and categories.';
    const { name, percentage, categories } = g as Record<string, unknown>;
    if (typeof name !== 'string' || name.trim() === '') return 'Each group needs a name.';
    if (typeof percentage !== 'number' || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
      return 'Each percentage must be a number from 0 to 100.';
    }
    if (!Array.isArray(categories) || categories.some(c => typeof c !== 'string')) {
      return 'Each group needs a list of categories.';
    }
    total += percentage;
  }
  if (Math.abs(total - 100) > 0.01) return 'Your groups must add up to 100%.';
  return null;
}

// Budget Goals (Ideal Setup)
router.get('/budget-goals', requireAuth, async (req: Request, res: Response) => {
  const userId = req.userId as string;
  try {
    const goal = await prisma.budgetGoal.findUnique({
      where: { userId },
      include: { groups: true }
    });
    res.json({ success: true, data: goal });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to load your budget groups');
    const goal = mockBudgetGoals.find(g => g.userId === userId);
    res.json({ success: true, data: goal || null });
  }
});

router.put('/budget-goals', requireAuth, async (req: Request, res: Response) => {
  const userId = req.userId as string;
  const { groups } = req.body ?? {};
  const invalid = validateGoalGroups(groups);
  if (invalid) {
    res.status(400).json({ success: false, message: invalid });
    return;
  }

  try {
    // Upsert the goal and replace its groups in one transaction: a failure leaves the old groups intact.
    const updatedGoal = await prisma.$transaction(async (tx) => {
      const goal = await tx.budgetGoal.upsert({ where: { userId }, update: {}, create: { userId } });
      await tx.budgetGoalGroup.deleteMany({ where: { budgetGoalId: goal.id } });
      for (const g of groups as GoalGroupInput[]) {
        await tx.budgetGoalGroup.create({
          data: {
            budgetGoalId: goal.id,
            name: g.name.trim(),
            percentage: g.percentage,
            categories: g.categories
          }
        });
      }
      return tx.budgetGoal.findUnique({ where: { id: goal.id }, include: { groups: true } });
    });
    res.json({ success: true, data: updatedGoal });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to save your budget groups');
    let goal = mockBudgetGoals.find(g => g.userId === userId);
    if (!goal) {
      goal = { id: `bg-mock-${Date.now()}`, userId, groups: [] };
      mockBudgetGoals.push(goal);
    }
    goal.groups = groups.map((g: any, i: number) => ({
      id: `bgg-mock-${Date.now()}-${i}`,
      name: g.name,
      percentage: parseFloat(g.percentage),
      categories: g.categories,
      budgetGoalId: goal.id
    }));
    res.json({ success: true, data: goal });
  }
});

// Implement/Activate Budget Plan for a Period (Transaction Generation Engine)
router.post('/budget-plans/:id/implement', requireAuth, async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const { startDate, endDate, accountId, expenseAccountId, savingsAccountId, execute } = req.body;

  if (!startDate || !endDate || !accountId) {
    res.status(400).json({ success: false, message: 'Start date, end date, and account are required to implement a budget plan.' });
    return;
  }

  const expAccId = expenseAccountId || accountId;
  const savAccId = savingsAccountId || accountId;

  try {
    const plan = await prisma.budgetPlan.findUnique({
      where: { id },
      include: { items: true }
    });

    if (!plan) {
      res.status(404).json({ success: false, message: 'Budget plan not found.' });
      return;
    }

    if (plan.userId !== req.userId) {
      res.status(404).json({ success: false, message: 'Budget plan not found.' });
      return;
    }
    const targetUserId = req.userId as string;

    // Referenced accounts must belong to the authenticated user
    // Request-supplied accounts must exist and be owned.
    const requestAccountIds = [...new Set([accountId, expenseAccountId, savingsAccountId].filter(Boolean) as string[])];
    const ownedRequestCount = await prisma.account.count({ where: { id: { in: requestAccountIds }, userId: targetUserId } });
    if (ownedRequestCount !== requestAccountIds.length) {
      res.status(404).json({ success: false, message: 'Account not found.' });
      return;
    }
    // Plan-item accounts: tolerate deleted accounts, but reject any that belong to another user.
    const itemAccountIds = [...new Set(plan.items.flatMap(i => [i.accountId, i.toAccountId]).filter(Boolean) as string[])];
    const foreignItemCount = await prisma.account.count({ where: { id: { in: itemAccountIds }, userId: { not: targetUserId } } });
    if (foreignItemCount > 0) {
      res.status(404).json({ success: false, message: 'Account not found.' });
      return;
    }
    // Archived accounts cannot take part in new money movements (D-043).
    const archived = await prisma.account.findFirst({
      where: { id: { in: [...requestAccountIds, ...itemAccountIds] }, userId: targetUserId, archivedAt: { not: null } },
      select: { name: true }
    });
    if (archived) {
      res.status(409).json({ success: false, code: 'ACCOUNT_ARCHIVED', message: `${archived.name} is archived. Restore it first, then try again.` });
      return;
    }

    let timePeriod = plan.name || `${startDate} - ${endDate}`;
    if (plan.timeframe) {
      try {
        const parsed = JSON.parse(plan.timeframe);
        if (parsed.details?.label) {
          timePeriod = parsed.details.label;
        } else if (parsed.details?.startDay && parsed.details?.endDay) {
          timePeriod = `Day ${parsed.details.startDay} - Day ${parsed.details.endDay}`;
        } else if (parsed.recurrence === 'BI_MONTHLY') timePeriod = 'Bi-Monthly';
        else if (parsed.recurrence === 'MONTHLY') timePeriod = 'Monthly (Day 1 - 30)';
        else if (parsed.recurrence === 'WEEKLY') timePeriod = 'Weekly';
        else if (parsed.recurrence === 'YEARLY') timePeriod = 'Yearly';
      } catch (_e) {}
    }

    const result = await prisma.$transaction(async (tx) => {
      // Deactivate other active budget plans for user
      await tx.budgetPlan.updateMany({
        where: { userId: targetUserId, NOT: { id } },
        data: { isActive: false }
      });

      // Update current plan as active
      const updatedPlan = await tx.budgetPlan.update({
        where: { id },
        data: {
          isActive: true,
          startDate: new Date(startDate),
          endDate: new Date(endDate),
          implementedAccountId: accountId
        },
        include: { items: true }
      });

      if (execute !== false) {
        // Process each item in the budget plan using its individual assigned accountId and toAccountId
        for (const item of plan.items) {
          const titleFormatted = `BP(${timePeriod}): ${item.categoryName}`;
          const targetAccId = item.accountId || accountId;
          const destAccId = item.toAccountId || accountId;

          if (item.type === 'INCOME') {
            await tx.transaction.create({
              data: {
                description: titleFormatted,
                amount: item.amount,
                type: 'INCOME',
                expenseType: 'FIXED',
                category: item.categoryName,
                accountId: targetAccId,
                date: new Date(startDate),
                userId: targetUserId
              }
            });
            await tx.account.update({
              where: { id: targetAccId },
              data: { balance: { increment: item.amount } }
            });
          } else if (item.type === 'TRANSFER') {
            const fee = (item as any).transferFee || 0;
            await tx.transaction.create({
              data: {
                description: titleFormatted,
                amount: item.amount,
                type: 'TRANSFER',
                category: 'Transfer',
                accountId: targetAccId,
                toAccountId: destAccId,
                date: new Date(startDate),
                userId: targetUserId
              }
            });
            await tx.account.update({
              where: { id: targetAccId },
              data: { balance: { decrement: item.amount } }
            });
            await tx.account.update({
              where: { id: destAccId },
              data: { balance: { increment: item.amount } }
            });
            // If transfer fee > 0, record it as a separate EXPENSE transaction
            if (fee > 0) {
              await tx.transaction.create({
                data: {
                  description: `BP(${timePeriod}): Transfer Fee — ${item.categoryName}`,
                  amount: fee,
                  type: 'EXPENSE',
                  expenseType: 'FIXED',
                  category: 'Transfer Fee',
                  accountId: targetAccId,
                  date: new Date(startDate),
                  userId: targetUserId
                }
              });
              await tx.account.update({
                where: { id: targetAccId },
                data: { balance: { decrement: fee } }
              });
            }
          } else if (item.type === 'SAVINGS') {
            const fee = (item as any).transferFee || 0;
            await tx.transaction.create({
              data: {
                description: titleFormatted,
                amount: item.amount,
                type: 'SAVINGS',
                category: item.categoryName,
                accountId: targetAccId,
                toAccountId: destAccId,
                date: new Date(startDate),
                userId: targetUserId
              }
            });
            await tx.account.update({
              where: { id: targetAccId },
              data: { balance: { decrement: item.amount } }
            });
            await tx.account.update({
              where: { id: destAccId },
              data: { balance: { increment: item.amount } }
            });
            // If transfer fee > 0, record it as a separate EXPENSE transaction
            if (fee > 0) {
              await tx.transaction.create({
                data: {
                  description: `BP(${timePeriod}): Transfer Fee — ${item.categoryName}`,
                  amount: fee,
                  type: 'EXPENSE',
                  expenseType: 'FIXED',
                  category: 'Transfer Fee',
                  accountId: targetAccId,
                  date: new Date(startDate),
                  userId: targetUserId
                }
              });
              await tx.account.update({
                where: { id: targetAccId },
                data: { balance: { decrement: fee } }
              });
            }
          } else if (item.type === 'EXPENSE') {
            await tx.transaction.create({
              data: {
                description: titleFormatted,
                amount: item.amount,
                type: 'EXPENSE',
                expenseType: 'FIXED',
                category: item.categoryName,
                accountId: targetAccId,
                date: new Date(startDate),
                userId: targetUserId
              }
            });
            await tx.account.update({
              where: { id: targetAccId },
              data: { balance: { decrement: item.amount } }
            });
          }
        }
      }

      return updatedPlan;
    });

    res.json({ success: true, message: 'Budget plan activated and actual transactions recorded!', data: result });
  } catch (err: any) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to implement budget plan');
    const plan = mockBudgetPlans.find(p => p.id === id && p.userId === req.userId);
    if (plan) {
      let timePeriod = plan.name || `${startDate} - ${endDate}`;
      if (plan.timeframe) {
        try {
          const parsed = JSON.parse(plan.timeframe);
          if (parsed.details?.label) {
            timePeriod = parsed.details.label;
          } else if (parsed.details?.startDay && parsed.details?.endDay) {
            timePeriod = `Day ${parsed.details.startDay} - Day ${parsed.details.endDay}`;
          } else if (parsed.recurrence === 'BI_MONTHLY') timePeriod = 'Bi-Monthly';
          else if (parsed.recurrence === 'MONTHLY') timePeriod = 'Monthly (Day 1 - 30)';
          else if (parsed.recurrence === 'WEEKLY') timePeriod = 'Weekly';
          else if (parsed.recurrence === 'YEARLY') timePeriod = 'Yearly';
        } catch (_e) {}
      }

      mockBudgetPlans.forEach(p => { if (p.userId === plan.userId) p.isActive = false; });
      plan.isActive = true;
      plan.startDate = startDate;
      plan.endDate = endDate;
      plan.implementedAccountId = accountId;

      for (const item of (plan.items || [])) {
        const titleFormatted = `BP(${timePeriod}): ${item.categoryName}`;
        const targetAccId = item.accountId || accountId;
        const destAccId = item.toAccountId || accountId;

        if (item.type === 'INCOME') {
          const newTx = {
            id: `tx-mock-${Date.now()}-${Math.random()}`,
            description: titleFormatted,
            amount: item.amount,
            type: 'INCOME',
            expenseType: 'FIXED',
            category: item.categoryName,
            accountId: targetAccId,
            date: new Date(startDate).toISOString(),
            userId: plan.userId
          };
          mockTransactions.unshift(newTx);
          const acc = mockAccounts.find(a => a.id === targetAccId);
          if (acc) acc.balance += item.amount;
        } else if (item.type === 'TRANSFER' || item.type === 'SAVINGS') {
          const fee = item.transferFee || 0;
          const newTx = {
            id: `tx-mock-${Date.now()}-${Math.random()}`,
            description: titleFormatted,
            amount: item.amount,
            type: item.type,
            category: item.categoryName,
            accountId: targetAccId,
            toAccountId: destAccId,
            date: new Date(startDate).toISOString(),
            userId: plan.userId
          };
          mockTransactions.unshift(newTx);
          const srcAcc = mockAccounts.find((a: any) => a.id === targetAccId);
          const destAcc = mockAccounts.find((a: any) => a.id === destAccId);
          if (srcAcc) srcAcc.balance -= item.amount;
          if (destAcc) destAcc.balance += item.amount;
          // If transfer fee > 0, record it as a separate EXPENSE transaction
          if (fee > 0) {
            const feeTx = {
              id: `tx-mock-${Date.now()}-${Math.random()}`,
              description: `BP(${timePeriod}): Transfer Fee — ${item.categoryName}`,
              amount: fee,
              type: 'EXPENSE',
              expenseType: 'FIXED',
              category: 'Transfer Fee',
              accountId: targetAccId,
              date: new Date(startDate).toISOString(),
              userId: plan.userId
            };
            mockTransactions.unshift(feeTx);
            if (srcAcc) srcAcc.balance -= fee;
          }
        } else if (item.type === 'EXPENSE') {
          const newTx = {
            id: `tx-mock-${Date.now()}-${Math.random()}`,
            description: titleFormatted,
            amount: item.amount,
            type: 'EXPENSE',
            expenseType: 'FIXED',
            category: item.categoryName,
            accountId: targetAccId,
            date: new Date(startDate).toISOString(),
            userId: plan.userId
          };
          mockTransactions.unshift(newTx);
          const acc = mockAccounts.find(a => a.id === targetAccId);
          if (acc) acc.balance -= item.amount;
        }
      }

      res.json({ success: true, message: 'Budget plan activated and actual transactions recorded!', data: plan });
      return;
    }
    handleDbError(err, res, 'Failed to implement budget plan');
  }
});

// Savings Goal Endpoints
router.get('/user/savings-goal', requireAuth, async (req: Request, res: Response) => {
  const userId = req.userId as string;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    res.json({ success: true, monthlySavingsGoal: user?.monthlySavingsGoal || 0 });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to load your savings goal');
    const user = mockUsers.find(u => u.id === userId);
    res.json({ success: true, monthlySavingsGoal: user?.monthlySavingsGoal || 0 });
  }
});

router.put('/user/savings-goal', requireAuth, async (req: Request, res: Response) => {
  const { monthlySavingsGoal } = req.body;
  const userId = req.userId as string;
  if (typeof monthlySavingsGoal !== 'number' || !Number.isFinite(monthlySavingsGoal) || monthlySavingsGoal < 0) {
    res.status(400).json({ success: false, message: 'Enter a goal of 0 or more.' });
    return;
  }
  const numericGoal = monthlySavingsGoal;
  try {
    const user = await prisma.user.update({
      where: { id: userId },
      data: { monthlySavingsGoal: numericGoal }
    });
    res.json({ success: true, monthlySavingsGoal: user.monthlySavingsGoal });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to save your savings goal');
    const user = mockUsers.find(u => u.id === userId);
    if (user) user.monthlySavingsGoal = numericGoal;
    res.json({ success: true, monthlySavingsGoal: numericGoal });
  }
});

export default router;
