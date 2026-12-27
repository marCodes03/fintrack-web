# Phases 3 and 4

# Phase 3: Safe plan activation (F5, N11, D-042)
Branch `phase-3-activation`. Needs the ledger service from Phase 2.

### 3.1 Schema and backfill
```prisma
model BudgetPlanActivation {
  id           String        @id @default(uuid())
  createdDate  DateTime      @default(now())
  planName     String
  startDate    DateTime
  endDate      DateTime
  budgetPlanId String?
  budgetPlan   BudgetPlan?   @relation(fields: [budgetPlanId], references: [id], onDelete: SetNull)
  userId       String
  user         User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  transactions Transaction[]
  @@index([budgetPlanId])
}
// Transaction
budgetPlanActivationId String?
budgetPlanActivation   BudgetPlanActivation? @relation(fields: [budgetPlanActivationId], references: [id], onDelete: SetNull)
@@index([budgetPlanActivationId])
```
Add the opposite relation lists on `BudgetPlan` and `User`. Run `npm run migrate:local -- budget_plan_activations`, then append this backfill to the generated SQL. It was tested on sample rows:
```sql
INSERT INTO "BudgetPlanActivation" ("id","planName","startDate","endDate","budgetPlanId","userId")
SELECT gen_random_uuid()::text, p."name", p."startDate", p."endDate", p."id", p."userId"
FROM "BudgetPlan" p
WHERE p."startDate" IS NOT NULL AND p."endDate" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "BudgetPlan" o WHERE o."userId" = p."userId" AND o."id" <> p."id" AND o."startDate" = p."startDate")
  AND EXISTS (SELECT 1 FROM "Transaction" t WHERE t."userId" = p."userId" AND t."date" = p."startDate" AND t."description" LIKE 'BP(%');

UPDATE "Transaction" t SET "budgetPlanActivationId" = a."id"
FROM "BudgetPlanActivation" a
WHERE t."userId" = a."userId" AND t."date" = a."startDate" AND t."description" LIKE 'BP(%';
```
**Limits to document:** a plan stores only its latest dates, so earlier periods are not protected. Plans that share a start date are skipped because the match would be a guess.

### 3.2 Activation route
Move the logic from `budgets.routes.ts` into `activateBudgetPlan()` in `server/src/execution/budget.execution.ts`. Request: `{ startDate, endDate, accountId, execute }`. Drop the unused `expenseAccountId` and `savingsAccountId` from the route and `ApiService`.

Checks before the database transaction: valid dates with end on or after start, else 400 `Choose a valid start and end date.`; `accountId` belongs to the user and is active.

In one `prisma.$transaction`:
1. Lock the user's plans: `SELECT "id" FROM "BudgetPlan" WHERE "userId" = ... ORDER BY "id" FOR UPDATE`. If the plan is not among them, 404.
2. If `execute !== false`:
   - **Overlap:** an activation of this plan where `startDate <= newEnd` and `endDate >= newStart` and at least one linked transaction still exists. If found, 409 `PLAN_PERIOD_USED`: `This plan already created transactions for <start> to <end>. Choose other dates, or delete those transactions first.`
   - **Items:** skip amounts of 0. Reject negative amounts. The source is the item's account or the default. TRANSFER and SAVINGS need a different destination.
   - An item whose account is archived, deleted or missing a destination: 400 `PLAN_ACCOUNT_UNAVAILABLE`: `Choose an account for "<item>" in this plan, then activate it again.` An item account belonging to someone else gives the same answer.
   - Build the full list of entries first. Keep the description format, `date = startDate` and `expenseType: 'FIXED'`. A transfer fee above 0 stays a **separate** EXPENSE in category `Transfer Fee`, with the main entry's `transferFee` at 0.
   - Create the activation row, call `applyLedgerChange(db, userId, [], allEntries)` **once**, then insert all rows with `budgetPlanActivationId`. One call means planned income can pay for planned expenses, whatever their order.
3. Deactivate the other plans, then activate this one with its dates and `implementedAccountId`.

Any error saves nothing. `INSUFFICIENT_BALANCE` keeps the ledger's message, which names the account. The success message is `Budget plan activated and transactions recorded.` or, with `execute: false`, `Budget plan activated. No transactions were recorded.` `execute: false` creates no activation row.

The development fallback uses the same entry builder and `computeBalances`.

### 3.3 Web dialog
In `budgets.component`: show errors **inside** the dialog, since the page banner sits behind it. Keep the dialog open on failure, and disable the button while saving. Rename "Re-Implement Period" to "Activate for another period".

### 3.4 Plan form checks
POST and PUT `/budget-plans`: name 1-100 characters, `timeframe` is valid JSON, items have a valid type, a category, and an amount of 0 or more with at most 2 decimals. Today bad amounts silently become 0. Item accounts must belong to the user.

### Tests
| Case | Expect |
|---|---|
| Same dates twice, and two requests at the same time | One set of transactions, one 409 |
| Overlap by one day / next period | 409 / succeeds |
| Delete that period's transactions, then activate again | Succeeds |
| `execute: false`, then execute for the same dates | Both succeed |
| Income 1,000 and expenses 900, starting balance 0 | Succeeds, balance 100 |
| Income 1,000 and expenses 1,100, starting balance 0 | 400, no rows, the previous plan stays active |
| Archived account in an item | 400 naming the item |
| Delete a plan with activations | Its transactions stay |
| Migration on a copy with old plans | Matches the rules in 3.1 |

- Docs: `budget-plans.md`, `server/directives/budgets.md`, `docs/architecture.md` (new table).
- Backup, then deploy API and web together.
- **Opus review: required.**

---

# Phase 4: Centavo check (F13)
Branch `phase-4-centavos`. **This is smaller than the first plan, which added Decimal columns.**

**Why:** the ledger rounds every balance to whole centavos, so errors no longer build up. A test adds ₱0.10 ten times and gets exactly ₱1.00. `Float` holds centavos exactly enough far beyond this app's amounts. New columns, a data copy and double writes would add risk for little benefit. Choose Decimal later if the app does heavy totals in SQL or handles amounts above about ₱10 trillion.

### 4.1 Confirm with Marco
Ask: keep `Float` with centavo rounding (recommended), or add Decimal columns. Log the answer as D-050. If he chooses Decimal, stop: that needs its own Opus plan. Prisma sends Decimal values as text, which would break the web app's sums.

### 4.2 Find old values with extra decimals (read-only)
```sql
SELECT 'Account' AS source, "id", "balance" AS value FROM "Account" WHERE "balance" <> round("balance"::numeric, 2)::float8
UNION ALL SELECT 'Transaction', "id", "amount" FROM "Transaction" WHERE "amount" <> round("amount"::numeric, 2)::float8
UNION ALL SELECT 'Transaction fee', "id", "transferFee" FROM "Transaction" WHERE "transferFee" <> round("transferFee"::numeric, 2)::float8
UNION ALL SELECT 'Plan item', "id", "amount" FROM "BudgetPlanItem" WHERE "amount" <> round("amount"::numeric, 2)::float8
UNION ALL SELECT 'Plan item fee', "id", "transferFee" FROM "BudgetPlanItem" WHERE "transferFee" <> round("transferFee"::numeric, 2)::float8
UNION ALL SELECT 'Savings goal', "id", "monthlySavingsGoal" FROM "User" WHERE "monthlySavingsGoal" <> round("monthlySavingsGoal"::numeric, 2)::float8;
```
No rows: nothing to do. Rows found: show Marco the values. Each account is corrected the next time it is used. Change stored data only if he approves the exact list.

### 4.3 Remaining writes
Confirm with tests that plan items and the savings goal reject more than 2 decimals, and that no code outside the ledger writes a balance.
- Docs: `docs/architecture.md`, `docs/features/README.md`.
- **Opus review:** short.
