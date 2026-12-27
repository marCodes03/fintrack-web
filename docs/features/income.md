# Feature: Income

**Code:** `src/app/components/income/*` (frontend view over [transactions](transactions.md))

## Purpose
Track money coming in.

## Behavior
- Lists transactions where `type = INCOME`, with a search filter, sort, and pagination. It shows a total for the filtered set.
- Multi-select with bulk delete (calls `POST /api/transactions/bulk-delete`).
- Create and edit use `income-slider`. Categories come from `RefIncomeCategory` (`GET /api/refs/income-categories`), and the target account comes from `GET /api/accounts`.
- Creating income increases the chosen account's balance. Deleting it reverses that.
- Budget plan implementation also generates INCOME transactions, described as `BP(<period>): <category>` with `expenseType = FIXED` (see [budget-plans](budget-plans.md)).
- If the main request fails, the page shows a rose "We couldn't load your data." banner with a Try again button instead of totals and lists, never ₱0.00 or an empty state (`app-load-error`, N2).
- Editing an income record sends every stored value back, and a changed amount or account moves the balances by the difference. The type can't change. New records carry a `clientRequestId` so a retry cannot duplicate them; a repeat with different details gives 409 `REQUEST_ID_REUSED` (D-052). A record with no account keeps none and the form shows `Choose an account`.

## Rules
- Amount, description, and account are required in the UI.
- Backend rules are in [transactions.md](transactions.md).
- After a record on an archived account is edited, a new income starts on the first active account. A record with a blank category keeps it blank when edited.
