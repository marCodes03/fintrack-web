# Feature: Accounts

**Code:** `server/src/routes/accounts.routes.ts`, `src/app/components/accounts/*`

## Purpose
Manage financial accounts (cash, bank, credit, savings, e-wallet) and their balances.

## Endpoints (`/api/accounts`)

| Method | Path | Rules | Errors |
|---|---|---|---|
| GET | `/` | The signed-in user's accounts, newest `updatedDate` first | 503 or 500 on database failure; mock store only outside production when the database is unreachable |
| POST | `/` | Requires name and type. Currency defaults to `PHP`. Balance defaults to 0. The account belongs to the signed-in user. | 400 missing name or type |
| PUT | `/:id` | Updates name and type. If the balance changed, it creates an `Adjustment` transaction (INCOME if the balance went up, EXPENSE if it went down) for the difference. | 404 not found |
| DELETE | `/:id` | Only allowed when balance is exactly 0 | 400 non-zero balance; 404 not found |

## Behavior
- Account types come from the reference table `RefAccountType` (code, label, icon, sortOrder).
- A `CREDIT` account is a liability. Its balance is negative while money is owed: expenses lower it and payments raise it. The dashboard adds that signed balance to net worth when credit is included. The account form and card show it as a positive amount owed (D-035).
- Non-credit accounts may not go negative (enforced in [transactions](transactions.md)).
- Create and edit use a slide-in panel (`account-slider`). Delete uses a confirm modal.
- Mock-store accounts use the `acc-mock-` ID prefix, and mock users use `user-mock-`. These IDs are routed straight to the mock store.
- If the main request fails, the page shows a rose "We couldn't load your data." banner with a Try again button instead of totals and lists, never ₱0.00 or an empty state (`app-load-error`, N2).

## Data
`Account { id, name, type, balance, currency, userId, audit fields }`. Deleting a user cascades to their accounts. Deleting an account sets `accountId` and `toAccountId` on its transactions to null.
