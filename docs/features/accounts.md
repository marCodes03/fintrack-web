# Feature: Accounts

**Code:** `server/src/routes/accounts.routes.ts`, `src/app/components/accounts/*`

## Purpose
Manage financial accounts (cash, bank, credit, savings, e-wallet) and their balances.

## Endpoints (`/api/accounts`)

| Method | Path | Rules | Errors |
|---|---|---|---|
| GET | `/` | The signed-in user's active accounts, newest `updatedDate` first. `?includeArchived=true` returns all. | 503 or 500 on database failure; mock store only outside production when the database is unreachable |
| POST | `/` | Name 1-60 characters; type is CASH, BANK, CREDIT, SAVINGS or E_WALLET; balance has at most 2 decimals (default 0); a non-credit account cannot start below zero. Currency defaults to `PHP`. | 400 with the message for the field |
| PUT | `/:id` | `name`, `type`, and optionally `balance` **with** `expectedBalance`. Runs in one database transaction with the account row locked. No `balance`: the balance does not change and nothing is recorded. A `balance` equal to the stored one is not a change. | 404; 409 `ACCOUNT_ARCHIVED`; 409 `BALANCE_CHANGED`; 400 type switch; 400 `INSUFFICIENT_BALANCE` |
| POST | `/:id/archive` | **Archives** the account (sets `archivedAt`). The balance must be zero to the centavo. The web app uses this URL, so an API from before archiving answers 404 instead of deleting the account. | 400 non-zero balance; 404 |
| DELETE | `/:id` | Does the same as `POST /:id/archive`. Kept for pages that were open before the release. | same |
| POST | `/:id/restore` | Clears `archivedAt` | 404 |

PUT rules for a changed `balance`: `expectedBalance` must equal the stored balance in centavos, otherwise 409 `BALANCE_CHANGED` ("This account changed since you opened it. Check the new balance and try again."). Then an `Adjustment` transaction (INCOME if the balance went up, EXPENSE if down) is created and the balance moves through the ledger, so both succeed or neither does. Switching between CREDIT and another type needs a zero balance (400 "Set the balance to zero before changing this account's type."). An archived account cannot be edited (409 `ACCOUNT_ARCHIVED`).

## Behavior
- Account types come from the reference table `RefAccountType` (code, label, icon, sortOrder).
- A `CREDIT` account is a liability. Its balance is negative while money is owed: expenses lower it and payments raise it. The dashboard adds that signed balance to net worth when credit is included. The account form and card show it as a positive amount owed (D-035).
- Non-credit accounts may not go negative (enforced by the ledger service, see [transactions](transactions.md)).
- Create and edit use a slide-in panel (`account-slider`). It sends `balance` and `expectedBalance` only when the person changed the balance (signs converted for cards), and reloads the accounts on `BALANCE_CHANGED`. The open form keeps the typed name and balance and shows `Balance is now ₱…` (a card shows the amount `owed`). The form sends as `expectedBalance` only the balance the person last saw in it (the balance when it opened, or the one shown after a `BALANCE_CHANGED` reload), rounded to exact centavos. A balance that reloads in the background is never used, so renaming an account cannot undo a change (D-053). "Balance is now" appears only once the reloaded balance has arrived, not while the reload is pending or if it fails. If the page already held a newer balance than the one the person saw when the 409 arrives, it is shown and used at once.
- "Delete" is now **Archive**: a dialog says "Archive this account? It will be hidden, and its history stays." with no typed confirmation, because it can be undone. A "Show archived" checkbox lists archived accounts, muted with an `Archived` badge and a Restore button. Archived accounts cannot be used in new money movements, including plan activation (409 `ACCOUNT_ARCHIVED`) (D-043).
- Mock-store accounts use the `acc-mock-` ID prefix, and mock users use `user-mock-`. These IDs are routed straight to the mock store.
- If the main request fails, the page shows a rose "We couldn't load your data." banner with a Try again button instead of totals and lists, never ₱0.00 or an empty state (`app-load-error`, N2).

## Data
`Account { id, name, type, balance, currency, archivedAt, userId, audit fields }`. Deleting a user cascades to their accounts. `archivedAt` is null for active accounts. Hard deletion no longer happens from the app; if an account row is deleted another way, `accountId` and `toAccountId` on its transactions become null and those records are `UNLINKED` (see [transactions](transactions.md)).
