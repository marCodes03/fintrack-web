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
import { activateBudgetPlan, buildPlanEntries, deleteBudgetPlanInDb, periodLabel } from '../execution/budget.execution';
import { LedgerAccount, LedgerError, computeBalances } from '../services/ledger.service';
import { MAX_AMOUNT, readDate, readMoney } from '../utils/validateEntry';
import { itemAccountIds, validatePlanBody } from '../utils/validatePlan';
import { requireAuth } from '../middleware/auth.middleware';
import { canUseMockFallback } from '../utils/dbErrors';

const router = Router();

/** True when every account ID belongs to the user. Archived accounts count: only ownership is checked when a plan is saved. */
async function ownsAccounts(userId: string, ids: string[]): Promise<boolean> {
  if (ids.length === 0) return true;
  try {
    return (await prisma.account.count({ where: { id: { in: ids }, userId } })) === ids.length;
  } catch (err) {
    // Development only: with the database unreachable the plan itself falls back to the in-memory store.
    if (!canUseMockFallback(err)) throw err;
    return ids.every(id => mockAccounts.some(a => a.id === id && a.userId === userId));
  }
}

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
  const parsed = validatePlanBody(req.body ?? {}, false);
  if (!parsed.ok) {
    res.status(parsed.status).json({ success: false, message: parsed.message });
    return;
  }
  const { name, timeframe, items } = parsed.value;
  try {
    if (!(await ownsAccounts(req.userId as string, itemAccountIds(items)))) {
      res.status(404).json({ success: false, message: 'Account not found.' });
      return;
    }
    const result = await BudgetOrchestrator.createBudgetPlan({ name: name as string, timeframe: timeframe as string, userId: req.userId as string, items });
    res.status(201).json(result);
  } catch (err) {
    return handleDbError(err, res, 'Failed to save the budget plan');
  }
});

// PUT /api/budget-plans/:id
router.put('/budget-plans/:id', requireAuth, async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const parsed = validatePlanBody(req.body ?? {}, true);
  if (!parsed.ok) {
    res.status(parsed.status).json({ success: false, message: parsed.message });
    return;
  }
  const { name, timeframe, items } = parsed.value;
  try {
    if (!(await ownsAccounts(req.userId as string, itemAccountIds(items)))) {
      res.status(404).json({ success: false, message: 'Account not found.' });
      return;
    }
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
    // The plan row is locked first, so a delete waits for an activation that is running.
    if (!(await deleteBudgetPlanInDb(id, req.userId as string))) {
      res.status(404).json({ success: false, message: 'Budget plan not found.' });
      return;
    }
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
  if (id.includes('\u0000')) {
    res.status(404).json({ success: false, message: 'Budget plan not found' });
    return;
  }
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

// Activate a budget plan for a period and record its transactions (all or nothing, through the ledger).
router.post('/budget-plans/:id/implement', requireAuth, async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const userId = req.userId as string;
  const { startDate: rawStart, endDate: rawEnd, accountId, execute: rawExecute } = req.body ?? {};
  const execute = rawExecute !== false;

  const startDate = readDate(rawStart);
  const endDate = readDate(rawEnd);
  if (!startDate || !endDate || endDate < startDate) {
    res.status(400).json({ success: false, message: 'Choose a valid start and end date.' });
    return;
  }
  if (typeof accountId !== 'string' || accountId === '') {
    res.status(400).json({ success: false, message: 'Choose an account.' });
    return;
  }
  if (id.includes('\u0000')) {
    res.status(404).json({ success: false, code: 'PLAN_NOT_FOUND', message: 'Budget plan not found.' });
    return;
  }
  if (accountId.includes('\u0000')) {
    res.status(404).json({ success: false, code: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' });
    return;
  }

  const message = execute
    ? 'Budget plan activated and transactions recorded.'
    : 'Budget plan activated. No transactions were recorded.';

  try {
    const plan = await activateBudgetPlan(userId, id, { startDate, endDate, accountId, execute });
    res.json({ success: true, message, data: plan });
  } catch (err) {
    if (err instanceof LedgerError) {
      res.status(err.status).json({ success: false, code: err.code, message: err.message });
      return;
    }
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to activate the budget plan');

    // Development fallback (database unreachable): the same entries and the same balance rules, in memory.
    const plan = mockBudgetPlans.find(p => p.id === id && p.userId === userId);
    if (!plan) {
      res.status(404).json({ success: false, code: 'PLAN_NOT_FOUND', message: 'Budget plan not found.' });
      return;
    }
    try {
      const own = mockAccounts.filter(a => a.userId === userId);
      const dflt = own.find(a => a.id === accountId);
      if (!dflt) throw new LedgerError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
      if (dflt.archivedAt) throw new LedgerError(409, 'ACCOUNT_ARCHIVED', `${dflt.name} is archived. Restore it first, then try again.`);
      if (execute) {
        const entries = buildPlanEntries(plan.items || [], {
          label: periodLabel(plan.name, plan.timeframe, startDate, endDate), defaultAccountId: accountId,
          isUsable: aid => own.some(a => a.id === aid && !a.archivedAt)
        });
        const next = computeBalances(own as LedgerAccount[], [], entries);
        next.forEach((balance, aid) => { own.find(a => a.id === aid)!.balance = balance; });
        for (const e of entries) {
          mockTransactions.unshift({ id: `tx-mock-${Date.now()}-${Math.random()}`, ...e, transferFee: 0, date: startDate.toISOString(), userId });
        }
      }
      mockBudgetPlans.forEach(p => { if (p.userId === userId) p.isActive = false; });
      plan.isActive = true;
      plan.startDate = startDate.toISOString();
      plan.endDate = endDate.toISOString();
      plan.implementedAccountId = accountId;
      res.json({ success: true, message, data: plan });
    } catch (mockErr) {
      if (mockErr instanceof LedgerError) {
        res.status(mockErr.status).json({ success: false, code: mockErr.code, message: mockErr.message });
        return;
      }
      throw mockErr;
    }
  }
});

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
  const { monthlySavingsGoal } = req.body ?? {};
  const userId = req.userId as string;
  if (typeof monthlySavingsGoal !== 'number' || !Number.isFinite(monthlySavingsGoal) || monthlySavingsGoal < 0) {
    res.status(400).json({ success: false, message: 'Enter a goal of 0 or more.' });
    return;
  }
  if (monthlySavingsGoal > MAX_AMOUNT) {
    res.status(400).json({ success: false, message: 'Enter a goal of 999,999,999.99 or less.' });
    return;
  }
  if (readMoney(monthlySavingsGoal) === null) {
    res.status(400).json({ success: false, message: 'Enter a goal of 0 or more, with up to 2 decimals.' });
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
