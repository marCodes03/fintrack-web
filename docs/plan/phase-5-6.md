# Phases 5 and 6

Prototype: https://claude.ai/artifact/QuHhG5PpmwW4frf8kzmGyG#play-Mobile (source `project/Mobile.dc.html`)
Design system: https://claude.ai/artifact/KDPJawajysChKXpsvBrQHP (`project/mobile.md`, `project/tokens.json`)
Follow the prototype for layout, spacing and wording. Follow the API and D-035 for data: real card debt is **negative**, the type code is `E_WALLET`, and dates and categories are never hard-coded.

## Design gate 5 (before Phase 5, with Opus)
- [ ] Account menu: links to budget plans, savings, references, reviews, change password, log out
- [ ] Home with no income, no groups, loading, and failed to load
- [ ] "Keep me signed in" on the sign-in screen
- [ ] **Marco decides what "Left to spend" counts.** Recommended: the total of non-savings group limits minus this month's expenses, including transfer fees, and leaving out `Adjustment` records from both income and expenses. The same rule applies on desktop, so the numbers match. Log as D-048

# Phase 5: Shell, sign-in, Home
Branches: `phase-5a-shell`, `phase-5b-session`, `phase-5c-home`. Deploy 5b on its own.

### 5.1 Tokens and viewport (F10, F11)
- `src/styles.css`: add `--border-strong`, `#7c8ba1` light and `#64748b` dark, and map `--color-border-strong` in `@theme`. Both are at least 3:1 on card and subtle surfaces, which empty review stars need.
- Dark `--border-subtle` becomes `#334155`, so borders show on nested panels. Check every page in dark mode. Update the design system artifact and `design.md` to match.
- New `src/app/services/viewport.service.ts`: signal `isPhone` from `matchMedia('(max-width: 767.98px)')`, updated on change, false when `matchMedia` is missing.

### 5.2 Shell
New in `src/app/layout/`:
| Component | Contract |
|---|---|
| `bottom-nav/` | Home `/dashboard`, Activity `/transactions`, Add, Plan `/budgets`, Accounts `/accounts`. `<nav aria-label="Main">`, links with `ariaCurrentWhenActive="page"`, 56px targets, 13px labels |
| `bottom-sheet/` | Inputs `open`, `title`; output `closed`; projected body and footer. Uses the existing `appDialog` directive and `overlay-leave`. 16px top corners, 300ms slide up, at most 92dvh, only the body scrolls |
| `mobile-header/` | Page title, hide amounts, theme, avatar |
| `account-sheet/` | Contents from the design gate |

- `app.html` renders `<app-bottom-nav>` once, when signed in, on a phone, and not on auth pages.
- `HeaderComponent` shows the mobile header on phones and stays as it is from 768px. Pages without a mobile design keep their current content under it.
- While the nav shows, `main` gets bottom padding of `calc(5.5rem + env(safe-area-inset-bottom))`. Add `viewport-fit=cover` to `index.html`.
- New `DataRefreshService`: `version` signal and `changed()`. Every save from a sheet calls `changed()`; page containers reload when it changes.
- New icons needed in `icon.component.ts`: `plus`, `x`, `chevron-right`. Same stroke style.
- **Done when:** focus moves into a sheet, stays there, returns on close; Escape closes it; crossing 767/768px while a form is open does not lose typed text or show two layouts.

### 5.3 One set of budget calculations (F8)
New `src/app/services/budget-summary.ts`. Pure functions, no Angular. Move the math out of `dashboard.component.ts` and use it on desktop as well:
```ts
interface GroupSummary { name: string; percentage: number; limit: number | null; actual: number; remaining: number | null; isSavings: boolean; over: boolean; categories: string[]; }
interface MonthSummary { income: number; expenses: number; saved: number; groups: GroupSummary[]; leftToSpend: number | null; }
summarizeMonth(transactions, goal, month: Date): MonthSummary
```
- The effective date is `expenseDate || date`, by local calendar month (D-017).
- With no income, `limit`, `remaining` and `leftToSpend` are `null`, and the screen says `Add this month's income to see your limits.` Never treat income as 1.
- Savings transactions count only in savings groups; other groups count only EXPENSE. Categories in no group still count toward expenses.
- Add in centavos, then divide by 100.
- **Tests:** no income, no goal, over limit, unknown category, first and last day of the month, December to January, card spending.

### 5.4 "Keep me signed in" (D-044)
| Where | Change |
|---|---|
| Schema | `User.tokenVersion Int @default(0)`, migration `user_token_version` |
| `jwt.ts` | Payload `{ sub, v, r }`: version and remember flag. `r` true: 30 days, else 6h. `verifyToken` returns `{ userId, version, remember }`. A token without `v` counts as version 0, so nobody is signed out by the deploy |
| `authCookie.ts` | `setAuthCookie(res, token, remember)` with matching `maxAge` |
| `auth.middleware.ts` | Load only `id` and `tokenVersion`. Missing user or different version: 401. **Database unavailable: 503, not 401**, or an outage signs everyone out. Mock users only through `canUseMockFallback` |
| `/login` | Optional `rememberMe`; only the value `true` counts |
| `/refresh` | Keeps the same `r`, so the 30 days restart with use |
| `/verify-email` | Always 6 hours |
| `/reset-password`, `/reset-password-otp` | Increase `tokenVersion` in the same update as the password, and clear the cookie. Message: `Password changed. Sign in again on all your devices.` |
| `auth.service.ts` | Store `fintrack_remember`; use a 30-day inactivity limit when set, else 6 hours. Clear it on log out |
| Sign-in page | Unchecked checkbox: `Keep me signed in for 30 days`, hint `Use only on your own device.` |

- **Tests:** cookie lifetimes; an old token without `v` works; after a password change the old cookie gets 401; refresh keeps the choice; a database outage gives 503 and the client stays signed in.

### 5.5 Home
- `dashboard.component.ts` stays the container: it loads data and builds the summary. Move the current template to `dashboard-desktop.component`, unchanged, and add `dashboard-mobile.component`. Children get data through `input()`, send events through `output()`, and never call the API.
- Home, in order: plan card (each group with its bar and what is left, then the total left to spend), net worth row that opens Accounts, four most recent records.
- **Done when:** phone and desktop show the same figures from the same data; screenshots at 360, 390, 767 and 768px, light and dark, match the prototype.
- Docs: `dashboard`, `authentication`, `platform`, `budget-goals`, `design.md`.
- **Opus review: required for 5b**, short for the rest.

---

## Design gate 6 (before Phase 6, with Opus)
- [ ] Add and edit: transfer fee, fixed or variable, blocked-change messages
- [ ] Transaction details for a record linked to an archived or deleted account
- [ ] Edit, archive and restore account
- [ ] Loading, empty, filtered-empty and failed states for Activity and Accounts

# Phase 6: Daily use
Branch `phase-6-daily-use`.

### 6.1 Load one month at a time (F7)
`GET /api/transactions` gains optional `from`, `to` (ISO date-times; `from` included, `to` not), `type`, `accountId` (source or destination) and `q` (title or category, any case, at most 100 characters). Invalid values give 400.
- **Without parameters the response is the same as today**, so other pages keep working.
- Effective date filter: `OR: [{ expenseDate: { gte, lt } }, { expenseDate: null, date: { gte, lt } }]`.
- With `from`, also return `olderDate`: the newest effective date before `from` that matches the other filters, or `null`. Use two `findFirst` queries and take the later one. The app jumps straight to that month, so empty months don't look like the end.
- The client sends the start of the local month as an ISO time.
- **Tests:** an expense dated the 1st and the last day lands in the right month for Manila; filters combine; another user's account ID returns nothing.

### 6.2 Activity
`transactions-mobile.component`: search with a 300ms delay, type chips, account filter, records grouped by day, and a `Show earlier` button driven by `olderDate`. Ignore responses that arrive after a newer search. Tapping a record opens details with Edit and Delete. Delete needs the word `delete`, as now.

### 6.3 Add and edit sheet
New `transactions/transaction-sheet.component`, opened by the Add button from any page.
- Fields, order and labels from the prototype. Categories come from `/refs`, accounts from the active list. Validation matches Phase 2, task 2.4.
- **Move the submit logic** (payload, request ID, error handling) from the four sliders into one `TransactionFormService`, and use it in the sliders too. Do this first, with the Phase 2 payload tests still passing.
- The plan effect line uses `summarizeMonth`. When editing, leave the old record out. Hide the line when there is no income or no group for the category.
- When offline or timed out: `We couldn't confirm this was saved. Try again; it won't be recorded twice.` Keep the form and the same request ID.

### 6.4 Accounts
`accounts-mobile.component`: net worth with the same Savings and Credit choices and the same `localStorage` keys as the dashboard, account list, add, edit, archive, restore. Card debt shows as a positive amount with `owed`. Tapping an account opens Activity filtered to it, through the URL so Back works.

- **Test by hand on a real phone:** add, edit and delete each type; airplane mode during a save, then retry, and confirm one record and the right balance; 2,000 records.
- Docs: `transactions`, `accounts`, `income`, `expenses`, `savings`.
- **Opus review:** short. Focus on 6.3.
