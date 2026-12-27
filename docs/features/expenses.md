# Feature: Expenses

**Code:** `src/app/components/expenses/*` (frontend view over [transactions](transactions.md))

## Purpose
Track spending and classify it as fixed or variable.

## Behavior
- Lists transactions where `type = EXPENSE`, with a search filter, sort, pagination, and a filtered total (absolute values).
- Multi-select with bulk delete.
- Create and edit use `expense-slider`. Categories come from `RefExpenseCategory` (`GET /api/refs/expense-categories`).
- `expenseType` is `FIXED` or `VARIABLE` (default `VARIABLE`).
- An optional `expenseDate` lets the user back-date an expense. The dashboard and reports use `expenseDate || date`.
- Creating an expense decreases the source account's balance. A non-credit account cannot go negative.
- Transfer fees from budget plan implementation are recorded as EXPENSE transactions with category `Transfer Fee`.
- If the main request fails, the page shows a rose "We couldn't load your data." banner with a Try again button instead of totals and lists, never ₱0.00 or an empty state (`app-load-error`, N2).
- Editing an expense sends every stored value back (including `expenseType` and `expenseDate`, which uses the local calendar day). A changed amount or account moves the balances by the difference, and an edit that would take a non-credit account below zero is refused. An expense with no `expenseDate` (from a plan or an adjustment) opens with the day it was recorded, so a title edit does not move it to today. A record with no account keeps none. The type can't change. New records carry a `clientRequestId`; a repeat with different details gives 409 `REQUEST_ID_REUSED` (D-052).
- After a record on an archived account is edited, a new expense starts on the first active account. A record with a blank category keeps it blank when edited.
