# Feature: Transactions (ledger)

**Code:** `server/src/routes/transactions.routes.ts`, `src/app/components/transactions/*`

## Purpose
The single ledger behind income, expenses, savings, and transfers. Every write keeps account balances in sync.

## Endpoints (`/api/transactions`)
All money changes go through `server/src/services/ledger.service.ts`. Nothing else changes the balance of an existing account, plan activation included. The development fallback (in-memory store) applies the same rules through `computeBalances`.

| Method | Path | Rules | Errors |
|---|---|---|---|
| GET | `/` | The signed-in user's transactions, newest `date` first | none (mock fallback outside production) |
| POST | `/` | Validates every field (below), then creates the record and moves the balances in one database transaction. 201 when created, 200 when the same `clientRequestId` was already saved (returns the first record). | 400 validation; 400 `INSUFFICIENT_BALANCE`; 404 account not found; 409 `ACCOUNT_ARCHIVED`; 409 `REQUEST_ID_REUSED` (D-052) |
| PUT | `/:id` | The body may contain any of the editable fields. The request must carry `X-FinTrack-Client: 2`, otherwise 409 `CLIENT_OUTDATED` and nothing changes (D-051). The type can't change: a different `type` gives 400 `The type can't change after saving.` Only the fields sent are validated, and a value equal to the stored one (including title and category) is not checked again. Undoes the old effect, applies the new one, and checks only the net change. | 400; 404; 409 `ACCOUNT_ARCHIVED`; 409 `UNLINKED` |
| DELETE | `/:id` | Undoes the balance effect and deletes, in one transaction | 404; 400 `INSUFFICIENT_BALANCE`; 409 `ACCOUNT_ARCHIVED`; 409 `UNLINKED` |
| POST | `/bulk-delete` | Body `{ ids: [] }`, at most 500, text only. One net change: all or nothing. Unknown or other people's IDs are skipped and listed in `skippedIds`. | 400 invalid, empty or too many IDs; same codes as DELETE |

Error bodies are `{ success: false, code, message }`. The web app shows `message` as it is.

### Fields (POST; PUT checks the ones it receives)
| Field | Rule | Message |
|---|---|---|
| `type` | INCOME, EXPENSE, TRANSFER or SAVINGS. POST only | `Choose a valid transaction type.` |
| `amount` | Number or numeric text, above 0, at most 2 decimals, at most 999,999,999.99 (`parseFloat` is not used: `"12abc"` is rejected) | `Enter an amount above 0, with up to 2 decimals.` |
| `transferFee` | 0 or more, at most 2 decimals. Forced to 0 unless TRANSFER | `Enter a fee of 0 or more.` |
| `description` | Trimmed, 1-200 characters, no NUL character (the same goes for category, account IDs and request IDs). A NUL in a PUT or DELETE `:id` gives 404 `NOT_FOUND`, and in a bulk-delete ID gives 400 `Invalid transaction IDs.` | `Enter a title.` |
| `accountId` | Required | `Choose an account.` |
| `toAccountId` | Required and different from `accountId` for TRANSFER and SAVINGS. Forced to null otherwise | `Choose two different accounts.` |
| `expenseDate` | Empty, or a date that exists (`2026-02-31` is refused) | `Enter a valid date.` |
| `expenseType` | FIXED or VARIABLE for EXPENSE (default VARIABLE). Null otherwise | `Choose fixed or variable.` |
| `clientRequestId` | Optional text, 8-64 characters | `Invalid request ID.` |

## Balance rules (create; edit undoes the old effect and applies the new one; delete applies the inverse)
Amounts are handled in whole centavos.

| Type | Source account (`accountId`) | Destination (`toAccountId`) |
|---|---|---|
| INCOME | + amount | none |
| EXPENSE | − amount | none |
| TRANSFER | − (amount + transferFee) | + amount |
| SAVINGS | − amount | + amount |

- **Savings needs both accounts.** New one-account savings deposits are no longer accepted. The web form never sent them (D-049). Older one-account records still show, and deleting one is blocked as `UNLINKED`.
- A non-`CREDIT` account that would end below zero **and** whose balance the change lowers is refused with 400 `INSUFFICIENT_BALANCE`. Only the net change of an edit counts. A card can go further negative.
- A money change on an archived account is refused with 409 `ACCOUNT_ARCHIVED`. A title, category or date edit still works.
- A transfer or savings record whose account was deleted earlier keeps working for title, category and date. Changing its amount or accounts, or deleting it, gives 409 `UNLINKED`.
- Two requests at the same time are safe: rows are locked in ID order, transactions first, then accounts. A repeated `clientRequestId` with the same details returns the first result. With different details it gives 409 `REQUEST_ID_REUSED` (D-052).
- `expenseType` is stored only for EXPENSE. Category defaults to `General`. UI views use `expenseDate || date` as the effective date.
- Mock-store fallback (development only) applies the same rules through `computeBalances`.

## UI
- Ledger page shows all types with filtering, sorting, pagination, multi-select, and bulk delete (with a confirm modal).
- Create and edit use a slide-in panel (`transaction-slider`). Opening Edit loads every stored value (type, expense type, title, amount, category, accounts, fee, date), and the type select is disabled with the hint "The type can't change after saving." Dates use the person's own time zone (`toLocalDate`).
- A form keeps what the person typed when a list reloads while it is open. Lists that arrive late only fill empty choices, and never while an edit form is open: a record with no account or no category keeps it blank, the form shows `Choose an account` or `Choose a category`, and a title edit is not blocked.
- Account pickers show a card as `₱250.00 owed`. Editing a record on an archived account lists that account as `<name> (Archived)` for that record only.
- New records get a `clientRequestId` (`crypto.randomUUID()`) when the form opens. It is kept across retries, renewed after a save, and sent only on POST. On `REQUEST_ID_REUSED` the form shows the message and the page reloads its list.
- Account names come from all accounts, including archived ones; a removed account shows `Deleted account`. Pickers offer only active accounts.
- The ledger is a table from 768px up. Below that each transaction is a card with every detail visible (D-036).
- If the main request fails, the page shows a rose "We couldn't load your data." banner with a Try again button instead of totals and lists, never ₱0.00 or an empty state (`app-load-error`, N2).
