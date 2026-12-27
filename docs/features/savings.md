# Feature: Savings & Monthly Savings Goal

**Code:** `src/app/components/savings/*`, savings-goal routes in `server/src/routes/budgets.routes.ts`

## Purpose
Record savings deposits and track progress toward a monthly savings target.

## Endpoints

| Method | Path | Rules | Errors |
|---|---|---|---|
| GET | `/api/user/savings-goal` | Returns the signed-in user's `monthlySavingsGoal` (0 if unset) | 401 not signed in |
| PUT | `/api/user/savings-goal` | Body `{ monthlySavingsGoal }`, a number of 0 or more, at most 999,999,999.99 (D-061), with up to 2 decimals (D-050). | 400 `Enter a goal of 0 or more.` (also when there is no body), `Enter a goal of 999,999,999.99 or less.`, or `Enter a goal of 0 or more, with up to 2 decimals.`; 401 not signed in |

Savings entries use `POST /api/transactions` with `type = SAVINGS` ([transactions.md](transactions.md)).

## Behavior
- Lists `SAVINGS` transactions with filtering, sorting, pagination, and bulk delete.
- A savings transaction moves money from the source to the destination account. One-account deposits are no longer accepted (D-049).
- Categories come from `RefSavingCategory`.
- Progress card: sum of this month's savings divided by the goal, capped at 100%. Shows 0 when the goal is 0 or less.
- The goal is stored on `User.monthlySavingsGoal`.
- The dashboard shows the same month-to-date progress.
- If the main request fails, the page shows a rose "We couldn't load your data." banner with a Try again button instead of totals and lists, never ₱0.00 or an empty state (`app-load-error`, N2).
- A savings record always has a source and a destination account. Editing opens with both loaded (N10), and the balance check adds back the old amount when the source is unchanged. A changed amount or account moves both balances by the difference. The balance check is skipped when the source is a card, or when neither amount nor source changed (the server still checks). A record with no account keeps none, and the form shows `Choose an account`. The type can't change. New records carry a `clientRequestId`; a repeat with different details gives 409 `REQUEST_ID_REUSED` (D-052). Goal: if the goal request fails the page shows the error banner, and saving the goal shows its error in the dialog.
- A savings record with a blank category keeps it blank when edited.
