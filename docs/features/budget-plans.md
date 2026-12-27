# Feature: Budget Plans

**Code:** `server/src/routes/budgets.routes.ts`, `server/src/services/budget.orchestrator.ts`, `server/src/execution/budget.execution.ts`, `server/directives/budgets.md`, `src/app/components/budgets/*`

## Purpose
Define reusable income, expense, savings, and transfer plans for a time period. Implementing a plan generates the matching transactions.

## Endpoints (mounted under `/api`)

| Method | Path | Rules | Errors |
|---|---|---|---|
| GET | `/budget-plans` | The signed-in user's plans with their items | none |
| POST | `/budget-plans` | Name 1-100 characters, `timeframe` a JSON object as text, items valid (below). The plan belongs to the signed-in user. | 400 with the message for the field; 404 item account not found |
| PUT | `/budget-plans/:id` | Checks only the fields sent. Takes the plan lock first, then replaces the items in one transaction. | 400; 404 |
| DELETE | `/budget-plans/:id` | Takes the plan lock first, then deletes the plan (items cascade). Its activations and transactions stay. | 404 |
| PUT | `/budget-plans/:id/deactivate` | Sets `isActive = false` | 404 |
| POST | `/budget-plans/:id/implement` | Activation, see below | 400 `Choose a valid start and end date.`; 400 `Choose an account.`; 400 `PLAN_ACCOUNT_UNAVAILABLE`; 400 `INSUFFICIENT_BALANCE`; 404; 409 `ACCOUNT_ARCHIVED`; 409 `PLAN_PERIOD_USED` |

Plan form checks (POST, and PUT for the fields it sends): items need a type (INCOME, EXPENSE, SAVINGS or TRANSFER), a category, and an amount of 0 or more with at most 2 decimals. A fee, if sent, follows the same rule. Item accounts must belong to the signed-in user (archived ones are allowed when saving). Text with a NUL character is refused. Messages are in D-057.

## Data
- `BudgetPlan { name, timeframe (JSON string), startDate, endDate, isActive, implementedAccountId, userId }`
- `BudgetPlanItem { type (INCOME | EXPENSE | SAVINGS | TRANSFER), categoryName, amount (>= 0), accountId?, toAccountId?, transferFee? }`
- `BudgetPlanActivation { planName, startDate, endDate, budgetPlanId? (set to null if the plan is deleted), userId }`. One row per run that recorded transactions. Each of those transactions has `budgetPlanActivationId` (set to null if the activation is deleted).
- `timeframe` JSON holds `recurrence` (NONE, DAILY, WEEKLY, BI_MONTHLY, MONTHLY, YEARLY) and `details` (`label`, `startDay`, `endDay`).

## Activation (`POST /budget-plans/:id/implement`)
Request: `{ startDate, endDate, accountId, execute }`. `execute` defaults to true. The logic is `activateBudgetPlan()` in `server/src/execution/budget.execution.ts`.

Checked before the database transaction: valid dates (end on or after start), and `accountId` is the user's own and active (404, or 409 `ACCOUNT_ARCHIVED`).

In one database transaction (any error saves nothing and leaves the previous plan active):
1. Lock all of the user's plans (`FOR UPDATE`, in id order). The plan, its items and the rest are read only after this, so an edit made while the activation waited is used. A plan edit or delete takes the same lock first. If the plan is not the user's: 404.
2. If `execute` is not false:
   - **Same period (D-042, D-054):** an activation of this plan whose dates overlap the new ones and that still has at least one transaction gives 409 `PLAN_PERIOD_USED`: `This plan already created transactions for <start> to <end>. Choose other dates, or delete those transactions first.` Delete that period's transactions and it can run again.
   - **Items:** amounts and fees are rounded to whole centavos and the rounded values are stored. An item that rounds to 0 is skipped. A negative amount gives 400 `PLAN_ITEM_INVALID`. An item account that is archived, deleted, someone else's, or a transfer or savings item without a different destination gives 400 `PLAN_ACCOUNT_UNAVAILABLE`: `Choose an account for "<item>" in this plan, then activate it again.` (D-056)
   - Entries use the item's own `accountId` and `toAccountId`, or the default account. Titles are `BP(<period label>): <category>`, dated `startDate`, FIXED expense type for income and expenses. A transfer or savings fee above 0 is a **separate** EXPENSE in category `Transfer Fee` (main entry fee 0).
   - The activation row is created, then the **whole list** goes through the ledger in one call (`applyLedgerChange`), so planned income can pay for planned expenses in any order, and `INSUFFICIENT_BALANCE` names the account. The transactions are then inserted together (`createMany`), each with the activation ID.
3. All other plans become inactive, and this one is activated with its dates and `implementedAccountId`.

Success messages: `Budget plan activated and transactions recorded.` or, with `execute: false` (no activation row, no transactions), `Budget plan activated. No transactions were recorded.` The period label comes from `timeframe.details.label` (POST and PUT refuse a label that is not text or contains a NUL, also when written as `\u0000`), then `Day X - Day Y`, then the recurrence name, then the plan name.

The development fallback (database unreachable, outside production) builds the same entries and applies `computeBalances` to the in-memory accounts. It does not check overlapping periods.

## UI
- Plan list with pagination. Create and edit use a large slider (`budget-plan-slider`) with item rows per type, categories, and accounts.
- The activation dialog computes the end date from the plan's timeframe. **Period end rule (D-060):** the end date is at most the day before the same day of the next month, so a day 1 to 30 plan opened in February ends on 28 February and the March period (1 to 30 March) does not overlap it. Shorter periods are not changed. Errors from the server show **inside** the dialog, which stays open. While the request runs, the dialog cannot be closed (Cancel is disabled, Escape and a click outside do nothing) and the main button is disabled. The plan card button for an active plan reads "Activate for another period".
- If the main request fails, the page shows a rose "We couldn't load your data." banner with a Try again button instead of totals and lists, never ₱0.00 or an empty state (`app-load-error`, N2).

## Architecture
Three layers: a directive (`directives/budgets.md`, SOP), an orchestrator (service with a development-only mock fallback; other failures are thrown and answered with the safe error response), and a deterministic execution layer (Prisma calls). Only plan list, create, and update go through the orchestrator. Delete, deactivate, and implement live in the route file.

## Known gaps
- Activations before the release are linked by a guess (D-054): a plan stores only its latest dates, so earlier periods are not protected, and plans that share a start date are not linked. Running such a period again is not refused.
