import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { mockAccounts, handleDbError, mockTransactions } from '../mockStore';
import { requireAuth } from '../middleware/auth.middleware';
import { canUseMockFallback } from '../utils/dbErrors';
import { LedgerError, MoneyEntry, applyLedgerChange } from '../services/ledger.service';
import { readSignedMoney } from '../utils/validateEntry';

const router = Router();
router.use(requireAuth);

const ACCOUNT_TYPES = ['CASH', 'BANK', 'CREDIT', 'SAVINGS', 'E_WALLET'];
const cents = (n: number): number => Math.round(n * 100);

const NAME_MSG = 'Enter a name of 1 to 60 characters.';
const TYPE_MSG = 'Choose a valid account type.';
const BALANCE_MSG = 'Enter a balance with up to 2 decimals.';
const NEGATIVE_START_MSG = "This kind of account can't start below zero.";
const BALANCE_CHANGED_MSG = 'This account changed since you opened it. Check the new balance and try again.';
const TYPE_SWITCH_MSG = "Set the balance to zero before changing this account's type.";

const readName = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || raw.includes('\u0000')) return null;
  const t = raw.trim();
  return t.length >= 1 && t.length <= 60 ? t : null;
};

function sendError(err: unknown, res: Response, fallbackMessage: string) {
  if (err instanceof LedgerError) {
    return res.status(err.status).json({ success: false, code: err.code, message: err.message });
  }
  return handleDbError(err, res, fallbackMessage);
}

const archivedError = (name: string) =>
  new LedgerError(409, 'ACCOUNT_ARCHIVED', `${name} is archived. Restore it first, then try again.`);

// GET /api/accounts  (?includeArchived=true returns archived accounts too)
router.get('/', async (req: Request, res: Response) => {
  const userId = req.userId as string;
  const includeArchived = req.query['includeArchived'] === 'true';
  try {
    const accounts = await prisma.account.findMany({
      where: { userId, ...(includeArchived ? {} : { archivedAt: null }) },
      orderBy: { updatedDate: 'desc' }
    });
    res.json({ success: true, data: accounts });
  } catch (err) {
    if (!canUseMockFallback(err)) return handleDbError(err, res, 'Failed to load accounts');
    const filtered = mockAccounts.filter(a => a.userId === userId && (includeArchived || !a.archivedAt));
    res.json({ success: true, data: filtered });
  }
});

// POST /api/accounts
router.post('/', async (req: Request, res: Response) => {
  const { type, balance, currency } = req.body ?? {};
  const userId = req.userId as string;

  const name = readName(req.body?.name);
  if (name === null) { res.status(400).json({ success: false, message: NAME_MSG }); return; }
  if (typeof type !== 'string' || !ACCOUNT_TYPES.includes(type)) { res.status(400).json({ success: false, message: TYPE_MSG }); return; }
  let startBalance = 0;
  if (balance !== undefined && balance !== null && balance !== '') {
    const b = readSignedMoney(balance);
    if (b === null) { res.status(400).json({ success: false, message: BALANCE_MSG }); return; }
    startBalance = b;
  }
  if (type !== 'CREDIT' && startBalance < 0) { res.status(400).json({ success: false, message: NEGATIVE_START_MSG }); return; }
  const cur = typeof currency === 'string' && currency.trim() ? currency.trim().slice(0, 8) : 'PHP';

  if (userId.startsWith('user-mock-')) {
    const newAcc = {
      id: `acc-mock-${Date.now()}`,
      name, type, balance: startBalance, currency: cur, userId, archivedAt: null,
      createdDate: new Date().toISOString(),
      updatedDate: new Date().toISOString()
    };
    mockAccounts.push(newAcc);
    res.status(201).json({ success: true, data: newAcc });
    return;
  }

  try {
    const newAcc = await prisma.account.create({ data: { name, type, balance: startBalance, currency: cur, userId } });
    res.status(201).json({ success: true, data: newAcc });
  } catch (err) {
    return handleDbError(err, res, 'Failed to create account');
  }
});

/** Locks one of the user's account rows for the rest of the transaction. */
async function lockAccount(db: Prisma.TransactionClient, userId: string, id: string) {
  const rows = await db.$queryRaw<{ id: string; name: string; type: string; balance: number; archivedAt: Date | null }[]>`
    SELECT "id", "name", "type", "balance"::float8 AS "balance", "archivedAt" FROM "Account"
    WHERE "id" = ${id} AND "userId" = ${userId} FOR UPDATE`;
  return rows[0] ?? null;
}

// PUT /api/accounts/:id
router.put('/:id', async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const userId = req.userId as string;
  const body = req.body ?? {};

  // Read and check what was sent before touching anything.
  let name: string | undefined;
  if (body.name !== undefined) {
    const n = readName(body.name);
    if (n === null) { res.status(400).json({ success: false, message: NAME_MSG }); return; }
    name = n;
  }
  let type: string | undefined;
  if (body.type !== undefined) {
    if (typeof body.type !== 'string' || !ACCOUNT_TYPES.includes(body.type)) { res.status(400).json({ success: false, message: TYPE_MSG }); return; }
    type = body.type;
  }
  let newBalance: number | undefined;
  let expectedBalance: number | undefined;
  if (body.balance !== undefined) {
    const b = readSignedMoney(body.balance);
    if (b === null) { res.status(400).json({ success: false, message: BALANCE_MSG }); return; }
    newBalance = b;
    if (body.expectedBalance !== undefined) {
      const e = readSignedMoney(body.expectedBalance);
      if (e === null) { res.status(400).json({ success: false, message: BALANCE_MSG }); return; }
      expectedBalance = e;
    }
  }

  if (id.startsWith('acc-mock-')) {
    try {
      const idx = mockAccounts.findIndex(a => a.id === id && a.userId === userId);
      if (idx === -1) { res.status(404).json({ success: false, message: 'Account not found.' }); return; }
      const current = mockAccounts[idx];
      if (current.archivedAt) throw archivedError(current.name);
      const finalType = type ?? current.type;
      if (finalType !== current.type && (current.type === 'CREDIT' || finalType === 'CREDIT') && cents(current.balance) !== 0) {
        throw new LedgerError(400, 'TYPE_SWITCH_NEEDS_ZERO', TYPE_SWITCH_MSG);
      }
      const changed = newBalance !== undefined && cents(newBalance) !== cents(current.balance);
      if (changed && (expectedBalance === undefined || cents(expectedBalance) !== cents(current.balance))) {
        throw new LedgerError(409, 'BALANCE_CHANGED', BALANCE_CHANGED_MSG);
      }
      if (changed && finalType !== 'CREDIT' && (newBalance as number) < 0) throw new LedgerError(400, 'INSUFFICIENT_BALANCE', NEGATIVE_START_MSG);
      const diff = changed ? (cents(newBalance as number) - cents(current.balance)) / 100 : 0;
      mockAccounts[idx] = { ...current, name: name ?? current.name, type: finalType, balance: changed ? newBalance : current.balance, updatedDate: new Date().toISOString() };
      if (changed) {
        mockTransactions.push({
          id: `tx-mock-${Date.now()}`, description: `Balance adjustment for ${mockAccounts[idx].name}`, amount: Math.abs(diff),
          type: diff > 0 ? 'INCOME' : 'EXPENSE', category: 'Adjustment', date: new Date().toISOString(), accountId: id,
          toAccountId: null, transferFee: 0, userId, createdDate: new Date().toISOString(), updatedDate: new Date().toISOString()
        });
      }
      res.json({ success: true, data: mockAccounts[idx] });
    } catch (err) {
      return sendError(err, res, 'Failed to update account');
    }
    return;
  }

  try {
    const updated = await prisma.$transaction(async db => {
      const current = await lockAccount(db, userId, id);
      if (!current) throw new LedgerError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
      if (current.archivedAt) throw archivedError(current.name);

      const finalType = type ?? current.type;
      if (finalType !== current.type && (current.type === 'CREDIT' || finalType === 'CREDIT') && cents(current.balance) !== 0) {
        throw new LedgerError(400, 'TYPE_SWITCH_NEEDS_ZERO', TYPE_SWITCH_MSG);
      }

      // A balance equal to the stored one is not a change: renaming never records an adjustment.
      const changed = newBalance !== undefined && cents(newBalance) !== cents(current.balance);
      if (changed && (expectedBalance === undefined || cents(expectedBalance) !== cents(current.balance))) {
        throw new LedgerError(409, 'BALANCE_CHANGED', BALANCE_CHANGED_MSG);
      }

      const finalName = name ?? current.name;
      await db.account.update({ where: { id }, data: { name: finalName, type: finalType } });

      if (changed) {
        const diff = (cents(newBalance as number) - cents(current.balance)) / 100;
        const adjustment: MoneyEntry = {
          type: diff > 0 ? 'INCOME' : 'EXPENSE', amount: Math.abs(diff), transferFee: 0, accountId: id, toAccountId: null
        };
        // Balance first, then the record: both happen in this transaction or neither does.
        await applyLedgerChange(db, userId, [], [adjustment]);
        await db.transaction.create({
          data: {
            description: `Balance adjustment for ${finalName}`,
            amount: adjustment.amount,
            type: adjustment.type,
            category: 'Adjustment',
            date: new Date(),
            userId,
            accountId: id
          }
        });
      }
      return db.account.findUniqueOrThrow({ where: { id } });
    });
    res.json({ success: true, data: updated });
  } catch (err) {
    return sendError(err, res, 'Failed to update account');
  }
});

// POST /api/accounts/:id/archive  (DELETE /:id does the same, see below)
async function archiveAccount(req: Request, res: Response): Promise<void> {
  const id = req.params['id'] as string;
  const userId = req.userId as string;
  const tooMuch = 'Cannot archive an account with a non-zero balance.';

  if (id.startsWith('acc-mock-')) {
    const idx = mockAccounts.findIndex(a => a.id === id && a.userId === userId);
    if (idx === -1) { res.status(404).json({ success: false, message: 'Account not found.' }); return; }
    if (cents(mockAccounts[idx].balance) !== 0) { res.status(400).json({ success: false, message: tooMuch }); return; }
    mockAccounts[idx] = { ...mockAccounts[idx], archivedAt: mockAccounts[idx].archivedAt ?? new Date().toISOString() };
    res.json({ success: true, message: 'Account archived.' });
    return;
  }

  try {
    await prisma.$transaction(async db => {
      const acc = await lockAccount(db, userId, id);
      if (!acc) throw new LedgerError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
      if (cents(acc.balance) !== 0) throw new LedgerError(400, 'NON_ZERO_BALANCE', tooMuch);
      if (!acc.archivedAt) await db.account.update({ where: { id }, data: { archivedAt: new Date() } });
    });
    res.json({ success: true, message: 'Account archived.' });
  } catch (err) {
    sendError(err, res, 'Failed to archive account');
  }
}
// The web app uses POST: an API from before archiving answers 404 instead of deleting the account.
router.post('/:id/archive', archiveAccount);
// Kept for older open pages. It archives too.
router.delete('/:id', archiveAccount);

// POST /api/accounts/:id/restore
router.post('/:id/restore', async (req: Request, res: Response) => {
  const id = req.params['id'] as string;
  const userId = req.userId as string;

  if (id.startsWith('acc-mock-')) {
    const idx = mockAccounts.findIndex(a => a.id === id && a.userId === userId);
    if (idx === -1) { res.status(404).json({ success: false, message: 'Account not found.' }); return; }
    mockAccounts[idx] = { ...mockAccounts[idx], archivedAt: null };
    res.json({ success: true, data: mockAccounts[idx] });
    return;
  }

  try {
    const acc = await prisma.account.findFirst({ where: { id, userId } });
    if (!acc) { res.status(404).json({ success: false, code: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' }); return; }
    const restored = await prisma.account.update({ where: { id }, data: { archivedAt: null } });
    res.json({ success: true, data: restored });
  } catch (err) {
    return sendError(err, res, 'Failed to restore account');
  }
});

export default router;
