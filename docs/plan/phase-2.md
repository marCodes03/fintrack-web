# Phase 2: Correct balances
Fixes F1, F3, F13, F14, N4, N5, N6, N7, N9, N10. Branch `phase-2-balances`. Needs Phase 1's test setup.
**Order matters:** 2.1 can ship alone at any time. 2.4 must never be deployed without 2.1.

### 2.1 Stop forms from sending wrong values (N6, N9, N10)
**Dates.** New `src/app/shared/local-date.ts`:
```ts
/** YYYY-MM-DD in the user's own time zone. toISOString() gives the UTC day, which is yesterday before 8am in Manila. */
export function toLocalDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
```
Replace all 9 uses of `new Date(...).toISOString().split('T')[0]` in `budgets.component.ts` (2), `expense-slider` (2), `expenses.component.ts` (3) and `transaction-slider` (2). **Keep** `tx.expenseDate.split('T')[0]`: that value is stored as a UTC date and is already right. Use `toLocalDate()` in place of the two private `formatLocalDate` helpers.

**Transactions page (N9).** `transactions.component.html` passes only `isOpen`, `isEditMode`, `editingId` and `accounts` to `<app-transaction-slider>`. Bind all of: `type`, `expenseType`, `description`, `amount`, `category`, `accountId`, `toAccountId`, `transferFee`, `expenseDate`.
- Add `expenseType` to the page, and set it in `startEdit()` and `resetForm()`.
- `startEdit()` also sets `expenseDate = tx.expenseDate ? tx.expenseDate.split('T')[0] : toLocalDate(new Date(tx.date))`. `resetForm()` sets it to `toLocalDate()`.

**Transaction slider.** In edit mode:
- The type select is disabled, with the hint `The type can't change after saving.`
- Accept `SAVINGS`: show the option only when `localType === 'SAVINGS'`, load saving categories, show the destination field, and send `toAccountId`.
- Do not fall back to the first account when an edited record has no account. Show an empty choice.

**Savings page (N10).** `startEdit()` sets `toAccountId = tx.toAccountId ?? ''`, and the template binds `[toAccountId]`. In edit mode the slider's own balance check must add back the old amount when the source is unchanged.
- **Done when:** component tests show that opening Edit on an expense, income, transfer and savings record gives a payload equal to the stored record. By hand: edit only the title of each type from each page, and confirm nothing else changed.

### 2.2 Schema
```prisma
// Account
archivedAt      DateTime?

// Transaction
clientRequestId String?
@@unique([userId, clientRequestId])
@@index([userId, date])
@@index([userId, expenseDate])
```
Create with `npm run migrate:local -- archive_accounts_and_request_ids`. The SQL must contain only `ADD COLUMN`, `CREATE UNIQUE INDEX` and `CREATE INDEX`.

### 2.3 Ledger service (F13, F14, N4)
1. Create `server/src/services/ledger.service.ts` from `code-ledger.md`, **unchanged**. It was tested with 14 tests against PostgreSQL 16 and Prisma 6.19.3.
2. Create `server/test/ledger.test.ts` from the same file.
3. From now on, nothing else in `server/src` changes the balance of an existing account. The one exception until Phase 3 was plan activation (Phase 3 moved it into the ledger), so a check was added there: if any account the plan would use is archived, answer 409 `ACCOUNT_ARCHIVED`.

Rules it applies:
| Situation | Result |
|---|---|
| Balance effects | The table in `docs/features/transactions.md`, in whole centavos |
| Edit | Undo the old effect, apply the new one, check only the net change |
| Non-credit account would end below zero **and** the change lowers it | 400 `INSUFFICIENT_BALANCE` |
| Money change on an archived account | 409 `ACCOUNT_ARCHIVED` |
| Transfer or savings record whose account was deleted earlier | Title, category and date can change. Amount, accounts and delete give 409 `UNLINKED` |
| Bulk delete | One net change: all or nothing |
| Repeated `clientRequestId` | Returns the first result |
| Requests at the same time | Rows locked in ID order, transactions first, then accounts |

### 2.4 Transaction routes (F1, F3, N7)
New `server/src/utils/validateEntry.ts`, used by POST and PUT:
| Field | Rule | Message |
|---|---|---|
| `type` | One of the four types. POST only | `Choose a valid transaction type.` |
| `amount` | Number or numeric text, above 0, at most 2 decimals, at most 999,999,999.99 | `Enter an amount above 0, with up to 2 decimals.` |
| `transferFee` | 0 or more, at most 2 decimals. Forced to 0 unless TRANSFER | `Enter a fee of 0 or more.` |
| `description` | Trimmed, 1-200 characters | `Enter a title.` |
| `accountId` | Required | `Choose an account.` |
| `toAccountId` | Required and different for TRANSFER and SAVINGS. Forced to null otherwise | `Choose two different accounts.` |
| `expenseDate` | Empty, or a valid date | `Enter a valid date.` |
| `expenseType` | FIXED or VARIABLE for EXPENSE, default VARIABLE. Null otherwise | `Choose fixed or variable.` |
| `clientRequestId` | Optional text, 8-64 characters | `Invalid request ID.` |

Do not use `parseFloat`: it reads `"12abc"` as 12. Test with `/^\d+(\.\d{1,2})?$/` on the text form.

| Route | New behavior |
|---|---|
| POST `/` | Validate, `createEntry`. 201 when created, 200 when repeated |
| PUT `/:id` | Load the row for its type. If the body has a different `type`, 400 `The type can't change after saving.` Validate only the fields sent, then `updateEntry` |
| DELETE `/:id` | `deleteEntries(prisma, userId, [id])`. If nothing was deleted, 404 |
| POST `/bulk-delete` | At most 500 IDs. Same response shape as now |

- Catch `LedgerError` and answer `res.status(e.status).json({ success: false, code: e.code, message: e.message })`. Everything else goes to `handleDbError`.
- Keep the development fallback, but have it call `computeBalances(mockAccounts, removed, added)` and write the result. Delete the repeated balance code.
- Copy the "savings needs both accounts" rule into the spec. New one-account savings deposits are no longer accepted; the web form never sent them.
- **Tests through HTTP:** each row of the validation table; every type through create, edit, delete; another user's ID gives 404; `"12abc"`, `-5`, `0`, `NaN`, `1e999` and `10.005` are rejected.

### 2.5 Accounts (D-043, N5)
| Route | Behavior |
|---|---|
| GET `/` | Active accounts. `?includeArchived=true` returns all |
| POST `/` | Name 1-60 characters; type is one of CASH, BANK, CREDIT, SAVINGS, E_WALLET; balance has at most 2 decimals; a non-credit account cannot start below zero |
| PUT `/:id` | `name`, `type`, and optionally `balance` **with** `expectedBalance` |
| DELETE `/:id` | Archives: sets `archivedAt`. 400 if the balance is not zero in centavos. The URL stays the same so older pages keep working |
| POST `/:id/restore` | Clears `archivedAt` |

PUT rules, all in one database transaction with the account row locked:
- No `balance` in the body: the balance does not change and no adjustment is recorded.
- `balance` sent and `expectedBalance` differs from the stored value in centavos: 409 `BALANCE_CHANGED`, `This account changed since you opened it. Check the new balance and try again.`
- Otherwise create the `Adjustment` entry and move the balance with `applyLedgerChange`, so both succeed or neither does.
- Switching between CREDIT and another type needs a zero balance: 400 `Set the balance to zero before changing this account's type.`
- An archived account cannot be edited: 409 `ACCOUNT_ARCHIVED`.

### 2.6 Web changes
- `ApiService.getAccounts(includeArchived = false)`. Pages that show account names load all accounts for names, and offer only active ones in pickers. For a removed account show `Deleted account`, not `Unknown Account`.
- `account-slider`: send `balance` and `expectedBalance` only when the person changed the balance. For cards, convert the sign on both.
- Accounts page: "Delete" becomes "Archive" in the button, dialog and messages. Text: `Archive this account? It will be hidden, and its history stays.` No typed confirmation, because it can be undone. Add a "Show archived" checkbox and a Restore button. Archived cards are muted and show an `Archived` badge.
- The four transaction forms: create one `clientRequestId` with `crypto.randomUUID()` when the form opens for a new record. Keep it across retries, make a new one after success, and send it only on POST.
- Show server messages as they are. On 409 `BALANCE_CHANGED`, reload the accounts.

### 2.7 Find records changed by the old bug
F1 and N9 may have left wrong balances. The old values were never stored, so they cannot be repaired automatically. Marco runs this read-only query and compares with real statements:
```sql
SELECT t."id", t."description", t."type", t."amount", a."name" AS account, t."createdDate", t."updatedDate"
FROM "Transaction" t LEFT JOIN "Account" a ON a."id" = t."accountId"
WHERE t."updatedDate" > t."createdDate" + interval '2 seconds'
ORDER BY t."updatedDate" DESC;
```

### Finish
- By hand on a local database: create, edit and delete each type on phone and desktop widths. After each step, compare the balance with a calculation on paper.
- Docs: `transactions`, `accounts`, `savings`, `income`, `expenses`. Remove the fixed Known gaps.
- Backup, then deploy API first and web right after. Pages opened before the release cannot edit transactions until reloaded (409 `CLIENT_OUTDATED`, D-051). Release steps and review fixes: [phase-2-fixes.md](phase-2-fixes.md), section E.
- **Opus review: required.** Focus on 2.1 payloads, lock order, ownership, and any balance change outside the ledger: `grep -rn "balance" server/src --include=*.ts`.
