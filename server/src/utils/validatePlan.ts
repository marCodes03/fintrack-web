import { readMoney } from './validateEntry';
import { BudgetPlanInput, BudgetPlanItemInput } from '../execution/budget.execution';

export type PlanCheck<T> = { ok: true; value: T } | { ok: false; status: number; message: string };

const NAME_MSG = 'Enter a plan name of 1 to 100 characters.';
const TIMEFRAME_MSG = 'The plan timeframe is not valid.';
const ITEMS_MSG = 'The plan items are not valid.';
const TYPES = ['INCOME', 'EXPENSE', 'SAVINGS', 'TRANSFER'];

const bad = (message: string): { ok: false; status: number; message: string } => ({ ok: false, status: 400, message });
const hasNul = (v: unknown): boolean => typeof v === 'string' && v.includes('\u0000');
const isBlank = (v: unknown): boolean => v === undefined || v === null || v === '';

function readItem(raw: unknown, n: number): PlanCheck<BudgetPlanItemInput> {
  if (!raw || typeof raw !== 'object') return bad(ITEMS_MSG);
  const i = raw as Record<string, unknown>;
  if (typeof i['type'] !== 'string' || !TYPES.includes(i['type'])) return bad(`Item ${n}: choose Income, Expense, Savings or Transfer.`);
  const category = typeof i['categoryName'] === 'string' ? i['categoryName'].trim() : '';
  if (!category || category.length > 100 || hasNul(category)) return bad(`Item ${n}: choose a category.`);
  const amount = readMoney(i['amount']);
  if (amount === null) return bad(`Item ${n}: enter an amount of 0 or more, with up to 2 decimals.`);
  let transferFee: number | null = null;
  if (!isBlank(i['transferFee'])) {
    transferFee = readMoney(i['transferFee']);
    if (transferFee === null) return bad(`Item ${n}: enter a fee of 0 or more, with up to 2 decimals.`);
  }
  const account = (v: unknown): string | null | undefined =>
    isBlank(v) ? null : typeof v === 'string' && !hasNul(v) ? v : undefined;
  const accountId = account(i['accountId']);
  const toAccountId = account(i['toAccountId']);
  if (accountId === undefined || toAccountId === undefined) return bad(ITEMS_MSG);
  return { ok: true, value: { type: i['type'], categoryName: category, amount, accountId, toAccountId, transferFee } };
}

/**
 * Checks the body of POST or PUT /budget-plans. `partial` (PUT) only checks the fields that were sent.
 * Account ownership is checked by the route, which has the database.
 */
export function validatePlanBody(
  body: Record<string, unknown>, partial: boolean
): PlanCheck<{ name?: string; timeframe?: string; items?: BudgetPlanItemInput[] }> {
  const value: { name?: string; timeframe?: string; items?: BudgetPlanItemInput[] } = {};

  if (!partial || body['name'] !== undefined) {
    const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
    if (!name || name.length > 100 || hasNul(name)) return bad(NAME_MSG);
    value.name = name;
  }

  if (!partial || body['timeframe'] !== undefined) {
    const tf = body['timeframe'];
    if (typeof tf !== 'string' || hasNul(tf)) return bad(TIMEFRAME_MSG);
    try {
      const parsed = JSON.parse(tf);
      if (parsed === null || typeof parsed !== 'object') return bad(TIMEFRAME_MSG);
      // The label ends up in transaction descriptions, so it must be text without a NUL (also when written as \u0000 in the JSON).
      const label = (parsed as { details?: { label?: unknown } }).details?.label;
      if (label !== undefined && (typeof label !== 'string' || hasNul(label))) return bad(TIMEFRAME_MSG);
    } catch (_e) {
      return bad(TIMEFRAME_MSG);
    }
    value.timeframe = tf;
  }

  if (body['items'] !== undefined && body['items'] !== null) {
    if (!Array.isArray(body['items']) || body['items'].length > 200) return bad(ITEMS_MSG);
    const items: BudgetPlanItemInput[] = [];
    for (let n = 0; n < body['items'].length; n++) {
      const item = readItem(body['items'][n], n + 1);
      if (!item.ok) return item;
      items.push(item.value);
    }
    value.items = items;
  }
  return { ok: true, value };
}

/** The account IDs the items refer to. */
export function itemAccountIds(items: BudgetPlanItemInput[] | undefined): string[] {
  return [...new Set((items ?? []).flatMap(i => [i.accountId, i.toAccountId]).filter((x): x is string => !!x))];
}

export type { BudgetPlanInput };
