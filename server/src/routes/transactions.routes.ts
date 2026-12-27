import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../prisma';
import { mockTransactions, mockAccounts, handleDbError } from '../mockStore';
import { requireAuth } from '../middleware/auth.middleware';
import { canUseMockFallback } from '../utils/dbErrors';
import {
  LedgerAccount, LedgerError, MoneyEntry, computeBalances, createEntry, deleteEntries, isUnlinked, updateEntry
} from '../services/ledger.service';
import { validateCreate, validatePatch } from '../utils/validateEntry';

const router = Router();
router.use(requireAuth);

const MAX_BULK_DELETE = 500;

/** Postgres refuses text with a NUL character, which would surface as a 500. */
const hasNul = (s: string): boolean => s.includes('\u0000');
const notFound = (res: Response): void => {
  res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Transaction not found.' });
};
const UNLINKED_MESSAGE =
  "This record is linked to a deleted account, so its amount and accounts can't be changed and it can't be deleted.";

/** A rule the person can act on goes out as it is. Everything else is a database problem. */
function sendError(err: unknown, res: Response, fallbackMessage: string) {
  if (err instanceof LedgerError) {
    return res.status(err.status).json({ success: false, code: err.code, message: err.message });
  }
  return handleDbError(err, res, fallbackMessage);
}

// --- Development fallback (no database): the same rules, applied to the in-memory arrays. ---

const asMoney = (t: any): MoneyEntry => ({
  type: t.type, amount: t.amount, transferFee: t.transferFee ?? 0, accountId: t.accountId ?? null, toAccountId: t.toAccountId ?? null
});

/** Moves the mock balances by undoing `removed` and applying `added`, using the same pure rules as the database path. */
function applyMockBalances(userId: string, removed: MoneyEntry[], added: MoneyEntry[]): void {
  const accounts = mockAccounts.filter(a => a.userId === userId) as LedgerAccount[];
  for (const [id, balance] of computeBalances(accounts, removed, added)) {
    const acc = mockAccounts.find(a => a.id === id);
    if (acc) acc.balance = balance;
  }
}

// GET /api/transactions
router.get('/', async (req: Request, res: Response) => {
  const userId = req.userId as string;
  try {
    const transactions = await prisma.transaction.findMany({
      where: { userId },
      orderBy: { date: 'desc' }
    });
    res.json({ success: true, data: transactions });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to load transactions');
    const filtered = mockTransactions.filter(t => t.userId === userId);
    res.json({ success: true, data: filtered });
  }
});

// POST /api/transactions
router.post('/', async (req: Request, res: Response) => {
  const userId = req.userId as string;
  const parsed = validateCreate(req.body ?? {});
  if (!parsed.ok) {
    res.status(400).json({ success: false, message: parsed.message });
    return;
  }
  const { input, clientRequestId } = parsed.value;

  try {
    if (!userId.startsWith('user-mock-')) {
      const { created, transaction } = await createEntry(prisma, userId, input, clientRequestId);
      res.status(created ? 201 : 200).json({ success: true, data: transaction });
      return;
    }

    // Fallback mode (mock user only)
    const repeated = clientRequestId && mockTransactions.find(t => t.userId === userId && t.clientRequestId === clientRequestId);
    if (repeated) {
      const same = repeated.type === input.type && repeated.description === input.description && repeated.category === input.category
        && Math.round(repeated.amount * 100) === Math.round(input.amount * 100)
        && Math.round(repeated.transferFee * 100) === Math.round(input.transferFee * 100)
        && repeated.accountId === input.accountId && repeated.toAccountId === input.toAccountId
        && repeated.expenseType === input.expenseType
        && (repeated.expenseDate ? new Date(repeated.expenseDate).getTime() : null) === (input.expenseDate?.getTime() ?? null);
      if (!same) {
        res.status(409).json({ success: false, code: 'REQUEST_ID_REUSED', message: 'Your first save went through with different details. Check the list and edit that record instead.' });
        return;
      }
      res.json({ success: true, data: repeated });
      return;
    }
    applyMockBalances(userId, [], [input]);
    const newTx = {
      id: `tx-mock-${Date.now()}-${Math.random()}`,
      ...input,
      expenseDate: input.expenseDate ? input.expenseDate.toISOString() : null,
      clientRequestId,
      userId,
      date: new Date().toISOString()
    };
    mockTransactions.unshift(newTx);
    res.status(201).json({ success: true, data: newTx });
  } catch (err) {
    return sendError(err, res, 'Failed to create transaction');
  }
});

/** Pages from before the ledger can send a wrong account on edit, so an edit must say it comes from a current page. */
function requireCurrentClient(req: Request, res: Response, next: NextFunction): void {
  if (Number(req.headers['x-fintrack-client']) >= 2) { next(); return; }
  res.status(409).json({ success: false, code: 'CLIENT_OUTDATED', message: 'This page is out of date. Reload it, then try again.' });
}

// PUT /api/transactions/:id
router.put('/:id', requireCurrentClient, async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const userId = req.userId as string;
  if (hasNul(id)) { notFound(res); return; }
  const body: Record<string, unknown> = req.body ?? {};

  try {
    const existing = await prisma.transaction.findFirst({ where: { id, userId } });
    if (!existing) {
      res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Transaction not found.' });
      return;
    }
    if (body['type'] !== undefined && body['type'] !== existing.type) {
      res.status(400).json({ success: false, message: "The type can't change after saving." });
      return;
    }
    const parsed = validatePatch(body, {
      type: existing.type, amount: existing.amount, transferFee: existing.transferFee,
      accountId: existing.accountId, toAccountId: existing.toAccountId,
      description: existing.description, category: existing.category
    });
    if (!parsed.ok) {
      res.status(400).json({ success: false, message: parsed.message });
      return;
    }
    const updated = await updateEntry(prisma, userId, id, parsed.value);
    res.json({ success: true, data: updated });
  } catch (err) {
    if (!canUseMockFallback(err)) return sendError(err, res, 'Failed to update transaction');
    try {
      const idx = mockTransactions.findIndex(t => t.id === id && t.userId === userId);
      if (idx === -1) {
        res.status(404).json({ success: false, message: 'Transaction not found.' });
        return;
      }
      const old = mockTransactions[idx];
      if (body['type'] !== undefined && body['type'] !== old.type) {
        res.status(400).json({ success: false, message: "The type can't change after saving." });
        return;
      }
      const parsed = validatePatch(body, { ...asMoney(old), description: old.description, category: old.category });
      if (!parsed.ok) {
        res.status(400).json({ success: false, message: parsed.message });
        return;
      }
      const patch = parsed.value;
      const next: MoneyEntry = {
        ...asMoney(old),
        amount: patch.amount ?? old.amount,
        transferFee: patch.transferFee ?? (old.transferFee ?? 0),
        accountId: patch.accountId === undefined ? old.accountId ?? null : patch.accountId,
        toAccountId: patch.toAccountId === undefined ? old.toAccountId ?? null : patch.toAccountId
      };
      const before = asMoney(old);
      const moneyChanged = JSON.stringify(before) !== JSON.stringify(next);
      if (moneyChanged) {
        if (isUnlinked(before) || !before.accountId) throw new LedgerError(409, 'UNLINKED', UNLINKED_MESSAGE);
        applyMockBalances(userId, [before], [next]);
      }
      mockTransactions[idx] = {
        ...old,
        ...patch,
        expenseDate: patch.expenseDate === undefined ? old.expenseDate : (patch.expenseDate ? patch.expenseDate.toISOString() : null)
      };
      res.json({ success: true, data: mockTransactions[idx] });
    } catch (mockErr) {
      return sendError(mockErr, res, 'Failed to update transaction');
    }
  }
});

// DELETE /api/transactions/:id
router.delete('/:id', async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const userId = req.userId as string;
  if (hasNul(id)) { notFound(res); return; }

  try {
    const { deletedIds } = await deleteEntries(prisma, userId, [id]);
    if (deletedIds.length === 0) {
      res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Transaction not found.' });
      return;
    }
    res.json({ success: true, message: 'Transaction deleted and account balance updated.' });
  } catch (err) {
    if (!canUseMockFallback(err)) return sendError(err, res, 'Failed to delete transaction');
    try {
      const idx = mockTransactions.findIndex(t => t.id === id && t.userId === userId);
      if (idx === -1) {
        res.status(404).json({ success: false, message: 'Transaction not found.' });
        return;
      }
      const row = asMoney(mockTransactions[idx]);
      if (isUnlinked(row)) throw new LedgerError(409, 'UNLINKED', UNLINKED_MESSAGE);
      applyMockBalances(userId, [row], []);
      mockTransactions.splice(idx, 1);
      res.json({ success: true, message: 'Transaction deleted (Fallback).' });
    } catch (mockErr) {
      return sendError(mockErr, res, 'Failed to delete transaction');
    }
  }
});

// POST /api/transactions/bulk-delete
router.post('/bulk-delete', async (req: Request, res: Response) => {
  const userId = req.userId as string;
  const { ids } = req.body ?? {};
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(i => typeof i !== 'string' || i === '' || hasNul(i))) {
    res.status(400).json({ success: false, message: 'Invalid transaction IDs.' });
    return;
  }
  if (ids.length > MAX_BULK_DELETE) {
    res.status(400).json({ success: false, message: `Delete at most ${MAX_BULK_DELETE} transactions at a time.` });
    return;
  }

  try {
    const { deletedIds, skippedIds } = await deleteEntries(prisma, userId, ids);
    const deletedCount = deletedIds.length;
    res.json({
      success: true,
      message: `${deletedCount} transactions deleted and account balances updated.`,
      deletedCount,
      skippedIds
    });
  } catch (err) {
    if (!canUseMockFallback(err)) return sendError(err, res, 'Failed to delete transactions');
    try {
      const unique = [...new Set(ids as string[])];
      const rows = mockTransactions.filter(t => unique.includes(t.id) && t.userId === userId);
      if (rows.some(r => isUnlinked(asMoney(r)))) throw new LedgerError(409, 'UNLINKED', UNLINKED_MESSAGE);
      applyMockBalances(userId, rows.map(asMoney), []);
      for (const r of rows) mockTransactions.splice(mockTransactions.indexOf(r), 1);
      const deletedIds = rows.map(r => r.id);
      const skippedIds = unique.filter(i => !deletedIds.includes(i));
      res.json({
        success: true,
        message: `${deletedIds.length} transactions deleted (Fallback).`,
        deletedCount: deletedIds.length,
        skippedIds
      });
    } catch (mockErr) {
      return sendError(mockErr, res, 'Failed to delete transactions');
    }
  }
});

export default router;
