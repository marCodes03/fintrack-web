# Phase 2 fixes: review findings to close before deploy

Written 2026-12-23 after the Opus review of `main...phase-2-balances` (tip `95b38a2`). For Sonnet.
Branch `phase-2-fixes`, created from `phase-2-balances`. No schema change. Do not push, merge or deploy.

Read `AGENTS.md`, `rules.md` and `docs/plan/00-start-here.md` first. Its section 3 rules apply. One commit per task. Copy this file to `docs/plan/phase-2-fixes.md` in the first commit.

**Marco's decisions (2026-12-23)**
- The API refuses edits from pages opened before this release.
- A repeated request ID with different details is refused, with a message.
- Some production cards are stored as positive debt and need correcting at release.

Code marked **Tested** was run on a copy of the branch: the 149 existing server tests plus 4 new ones, and the 17 existing web tests plus 1 new one, all passed. The rest is not tested yet.

---

## A. Must fix

### A1. Refuse edits from old pages
**Why:** the old Savings page sends the second account in the list as the destination, whatever the record says. With the new API, a title-only edit moves real money.

1. `server/src/routes/transactions.routes.ts` (**Tested**). Import `NextFunction`, add this above the PUT route, and use it: `router.put('/:id', requireCurrentClient, async ...`.
```ts
/** Pages from before the ledger can send a wrong account on edit, so an edit must say it comes from a current page. */
function requireCurrentClient(req: Request, res: Response, next: NextFunction): void {
  if (Number(req.headers['x-fintrack-client']) >= 2) { next(); return; }
  res.status(409).json({ success: false, code: 'CLIENT_OUTDATED', message: 'This page is out of date. Reload it, then try again.' });
}
```
2. `src/app/services/auth.interceptor.ts`: add `'X-FinTrack-Client': '2'` to `setHeaders`.
3. `server/test/helpers.ts`: add the same header to `CSRF_HEADERS`.
- **Tests:** a PUT without the header gives 409 `CLIENT_OUTDATED` and no balance changes. A web test checks that the interceptor sends the header.

### A2. Archive through a new URL
**Why:** `DELETE /accounts/:id` on the API that is live today permanently deletes the account. If the new web app goes live first, its Archive button would do that.

1. `server/src/routes/accounts.routes.ts` (**Tested**): turn the DELETE handler into `async function archiveAccount(req: Request, res: Response)`, body unchanged, then:
```ts
// The web app uses POST: an API from before archiving answers 404 instead of deleting the account.
router.post('/:id/archive', archiveAccount);
// Kept for older open pages. It archives too.
router.delete('/:id', archiveAccount);
```
2. `accounts.component.ts`, `executeArchive()`: call `POST /accounts/:id/archive` with `{}`.
- **Tests:** archive works by POST and by DELETE; another user's account gives 404; a web test checks that Archive sends no DELETE.

### A3. Refuse a repeated request ID with different details
**Why:** ₱100 saves but the reply is lost. The person changes it to ₱1,000 and saves again. The API returns the ₱100 record and the page says it was recorded.

1. `server/src/services/ledger.service.ts` (**Tested**). Add above `createEntry`:
```ts
/** True when a repeated request carries the same details as the record it created. */
function isSameEntry(saved: Transaction, input: EntryInput): boolean {
  return saved.type === input.type && saved.description === input.description && saved.category === input.category
    && cents(saved.amount) === cents(input.amount) && cents(saved.transferFee) === cents(input.transferFee)
    && saved.accountId === input.accountId && saved.toAccountId === input.toAccountId
    && saved.expenseType === input.expenseType
    && (saved.expenseDate?.getTime() ?? null) === (input.expenseDate?.getTime() ?? null);
}

/** The first result of a repeated request. Different details are refused, never dropped silently. */
function repeated(saved: Transaction, input: EntryInput): { created: false; transaction: Transaction } {
  if (!isSameEntry(saved, input)) {
    throw new LedgerError(409, 'REQUEST_ID_REUSED', 'Your first save went through with different details. Check the list and edit that record instead.');
  }
  return { created: false, transaction: saved };
}
```
In `createEntry`, return `repeated(previous, input)` and `repeated(first, input)` in the two places that return `{ created: false, ... }`.

2. Apply the same rule in the development fallback in `transactions.routes.ts`.
3. The four transaction forms: add a `stale` output and emit it on `REQUEST_ID_REUSED`. Each page answers it with `loadData()`, so the first record appears in the list. Do A4 first, or the reload clears the message.
- **Tests:** same ID and same details gives 200. A different amount, title, category or date gives 409, and the balance moves once. Five parallel requests with one ID and different amounts give one 201 and four 409.

### A4. Keep what the person typed when a list reloads
**Why:** every form resets when any input changes. After `BALANCE_CHANGED` the typed values and the message disappear.

1. `account-slider.component.ts` (**Tested**): change the condition in `ngOnChanges` to
```ts
if (this.isOpen && (changes['isOpen'] || changes['editingId'])) {
```
2. Under the balance field, after a `BALANCE_CHANGED` answer, show the current balance: `Balance is now <app-amount>.` For a card, show the positive amount and `owed`. The next save uses the new balance as `expectedBalance`.
3. The four transaction forms (**Tested**): reset the fields only when `isOpen` or `editingId` changed. Otherwise, for a new record only, fill choices that are still empty:
```ts
if (!this.isOpen) return;
if (!changes['isOpen'] && !changes['editingId']) {
  // Lists that arrive while the form is open only fill empty choices. What the person typed stays.
  if (!this.isEditMode) this.fillEmptyChoices();
  return;
}
```
`fillEmptyChoices()` sets the account to the first one, the destination to the second, and the category to the first, each only when empty.
- **Tests:** after `BALANCE_CHANGED` and a reload, the name, the typed balance and the message stay, and the next PUT sends the new `expectedBalance`. A new-expense form opened before the accounts load still gets a default account.

### A5. Accounts with leftover decimals
**Why:** old balances such as `0.30000000000000004` are sent as `expectedBalance` and refused with 400.

`account-slider.component.ts` (**Tested**): `payload.expectedBalance = Math.round(stored * 100) / 100;`
- **Test:** a stored balance of `0.1 + 0.2` sends `0.3`.

### A6. Edit forms must send the stored values
1. **Date:** `expenses.component.ts:282`, use `toLocalDate(new Date(tx.date))` in place of `toLocalDate()`. Expenses created by a plan or an adjustment have no `expenseDate`, so a title edit moves them to today.
2. **Missing account:** in edit mode the expense, income and savings forms must not fall back to the first account. Use `this.isEditMode ? this.accountId : (...)`, and the same for `toAccountId` in savings (**Tested**). Add the empty `Choose an account` option, as in `transaction-slider.component.html`.
3. **Required-account check, all four forms:** skip it in edit mode when the accounts are unchanged from the stored record. The Transactions form has this problem too: it shows `Choose an account.` and blocks a title-only edit. The review wrongly said that form was fine.
4. **Savings balance check** (`savings-slider.component.ts:104`): skip it when the source is a CREDIT account, or when the amount and source are both unchanged. The server still checks.
- **Tests:** add to `edit-payloads.spec.ts`: an expense with no `expenseDate`; an expense, income and savings record with no account, on every page that can edit them; savings from a card.

### A7. Partly failed loads
| File | Change |
|---|---|
| `dashboard.component.ts:326,334` | Set `loadFailed` when the savings goal or budget goal request fails |
| `savings.component.ts:293` | Set `loadFailed` when the goal request fails. Try again reloads the goal too |
| `savings.component.ts`, `saveGoal()` | Show an error in the dialog when saving fails |
| `budgets.component.ts:162` | Set `loadFailed` when accounts fail to load |
- **Tests:** fail only that one request and expect the banner, with no "No goal set" text.

### A8. Local-only guards
**Why:** `postgresql://u:p@localhost:5433/x_test?host=<remote>` passes the guard, but the `pg` driver connects to the remote host.

1. `server/test/db-guard.ts` (**Tested**): throw when `searchParams` has `host` or `hostaddr`.
2. `server/scripts/migrate-local.mjs`: the same check, and require the database name to end in `_migrations`. Prisma resets that database.
- **Tests:** the guard refuses a URL with `?host=`.

---

## B. Small fixes, one commit
1. `readDate` in `validateEntry.ts`: reject dates that don't exist, such as `2026-02-31`.
2. `validatePatch`: skip `description` and `category` when equal to the stored value. Pass both in from the route and the fallback.
3. Reject text containing a NUL character with the field's normal message.
4. `PUT /budget-goals` with no body: 400 instead of 500.
5. Account pickers: show a card as `₱250.00 owed`, not `₱-250.00`. Keep the `maskedAmount` pipe.
6. Editing a record on an archived account: show that account in the picker as `<name> (Archived)`, for that record only.
7. Docs and scripts: add the new migration to `docs/features/platform.md`. Remove the `prisma:migrate` script. Point `.agents/skills/db-safeguard/SKILL.md` to `npm run migrate:local`.

**Not in this branch:** the plan activation deadlock (Phase 3 moves it into the ledger), and the in-memory users in the two password-reset routes (Phase 5).

## C. Docs
- `docs/decision.md`, using the template. D-050 stays reserved for Phase 4.
  - **D-051:** the API refuses transaction edits from pages without `X-FinTrack-Client: 2`. Raise the number only when an older page could send harmful values.
  - **D-052:** a repeated `clientRequestId` with different details gives 409 `REQUEST_ID_REUSED`. This extends D-039.
- Update `docs/features/transactions.md`, `accounts.md`, `savings.md` and `expenses.md`.
- `docs/plan/phase-2.md`, Finish: remove "An older open page still works". Link to section E here.
- Add this branch to the status table in `00-start-here.md`.

## D. Checks
```
npm run build
npx ng test --watch=false
cd server && npm run build && npm test
```
Then Marco's manual pass on a local database: create, edit and delete each type at phone and desktop widths, comparing balances with paper. Check the archive dialog in both themes.

**Opus review: required** for A1 to A4.

---

## E. Release steps (Marco)
Choose a quiet time and stop using the app until step 7.

1. Turn off automatic production deploys on Vercel, so the web app cannot go live before the API.
2. Take the Supabase backup.
3. Run the two read-only card queries: section 7 of `claude/mobile-app-and-fixes-handoff.md`, and task 0.1 in `phase-0-1.md`. Compare each card with its statement. The query only suggests; the statement decides.
4. Deploy the API. Render applies the migration on start. Wait until `/api/health` answers `ok` and Render shows the new commit as live.
5. Correct each card in the Supabase SQL editor. The balance is **negative** for money owed: ₱5,000 owed is `-5000`.
```sql
BEGIN;
UPDATE "Account"
SET "balance" = -5000.00, "updatedDate" = now()   -- minus what you owe
WHERE "id" = '<card id>'
  AND "type" = 'CREDIT'
  AND abs("balance" - (5000.00)) < 0.005          -- the balance stored now
RETURNING "id", "name", "balance";
-- Exactly one row, with the right name and balance? Run COMMIT; Otherwise run ROLLBACK;
COMMIT;
```
Run it up to `RETURNING` first and check the row before `COMMIT`. If your editor does not keep a transaction open between runs, run only the `UPDATE`. Its conditions still protect other accounts. Do not use Edit Account for this: it records a false expense.

6. Release the web app on Vercel.
7. Reload every open tab, on every device. Check that card amounts and net worth match your statements.
8. Run the read-only query in `phase-2.md` task 2.7 to find records changed by the old edit bug.

**If something is wrong:** roll back the web app first, then the API. The new columns can stay, because the old API ignores them. After a rollback, do not delete accounts: the old API deletes them permanently. The old dashboard also subtracts card balances, so net worth will look wrong for corrected cards.

---

## Prompt for the Sonnet chat
```
Read AGENTS.md, rules.md, docs/plan/00-start-here.md and phase-2-fixes.md.
Create branch phase-2-fixes from phase-2-balances. Do section A in this order: A1, A2, A4, A3, A5, A6, A7, A8. Then B and C.
Before editing, open each file the task names and confirm it still matches the description.
After each task: run its tests, show me the real output, and commit only the files you changed.
If anything does not match, stop and ask me with 2-4 options. Do not improvise.
Do not do section E. Do not push, merge or deploy.
At the end: run section D and list what you could not verify.
```
