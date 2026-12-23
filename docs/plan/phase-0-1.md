# Phases 0 and 1

# Phase 0: Clean base
Branch `phase-0-clean-base`. No API or data changes.

### 0.1 Commit the finished work
1. Run `git diff --ignore-space-at-eol --stat`. Expect 15 files: `docs/decision.md`, 3 feature specs, 10 files under `src/app/components`, and `src/styles.css`. If the list differs, stop and show it.
2. Stage only those files by name. Commit: `feat(ui): signed card balances and 768px card layout (D-035, D-036)`.
3. Copy this plan into `docs/plan/` and commit it.

**Marco, before D-035 is deployed:** run the query in section 7 of the handoff. It is read-only. Then run this one, which finds cards where that suggestion may be wrong because the other account was deleted:
```sql
SELECT a."id", a."name", COUNT(*) AS unlinked
FROM "Transaction" t JOIN "Account" a ON a."id" = COALESCE(t."accountId", t."toAccountId")
WHERE a."type" = 'CREDIT' AND t."type" IN ('TRANSFER','SAVINGS')
  AND (t."accountId" IS NULL OR t."toAccountId" IS NULL)
GROUP BY a."id", a."name";
```
Use the card statement for those. Do not correct a card through Edit Account.

### 0.2 F12 and F15
- `src/app/app.spec.ts`: replace the "should render title" test with one that checks a `router-outlet` is rendered. Provide `provideRouter([])` in the test setup.
- `transactions.component.html`: remove the 2px overflow at exactly 1024px. Measure `scrollWidth - clientWidth` on the table wrapper first. Reduce cell padding at `lg` only. Do not hide overflow or change columns.
- **Done when:** tests pass; overflow is 0 at 1024px and still 0 at 768px and 1280px.

### 0.3 Docs that no longer match the code
| File | Change |
|---|---|
| `docs/features/authentication.md` | Remove the Known gaps about plain text, OTP expiry and missing tokens. Keep "codes are lost on restart" and "no server-side session cancel" |
| `docs/features/platform.md` | Fix Fallback, Known gaps (CORS, auth) and the migrations list (add `add_email_verified`) |
| `docs/features/README.md` | Shared conventions: the user comes from the session cookie, never from `userId` |
| `accounts`, `transactions`, `budget-plans`, `budget-goals`, `savings`, `reviews` specs | Remove `?userId=`. In reviews, only your own reviews are returned |
| `docs/architecture.md` | Correct the security section the same way |
| `design.md` | Cards use 12px radius and a solid header |

Read the code for each claim before writing it. Then append D-037 to D-046 (start-here, section 5).
- **Done when:** `grep -rn "userId=" docs/features` returns nothing.

---

# Phase 1: No false "success" (F2, F4, F9, N1, N2)
Branch `phase-1-honest-errors`. No schema change.

### 1.1 Test setup and safe local scripts
**New dev dependencies in `server/`:** `vitest`, `supertest`, `@types/supertest`. Nothing else.
1. Split `server/src/index.ts`: move everything except `app.listen` and the `JWT_SECRET` exit into `server/src/app.ts`, exported as `app`. `index.ts` imports it and listens. Behavior must not change.
2. `server/test/setup-env.ts`: set `DATABASE_URL` and `DIRECT_URL` from `TEST_DATABASE_URL`, default `postgresql://fintrack:fintrack_secret_password@localhost:5432/fintrack_test`. Set `JWT_SECRET` to a test value and `NODE_ENV=test`. **Throw unless the host is localhost or 127.0.0.1 and the database name ends in `_test`.** It must run before any import of `prisma.ts`.
3. `server/test/global-setup.ts`: same guard, then `npx prisma migrate deploy` with that URL.
4. `server/vitest.config.ts`: `setupFiles`, `globalSetup`, `fileParallelism: false`.
5. `server/scripts/migrate-local.mjs <name>`: runs `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url <local fintrack_migrations URL> --script` and writes the output to `prisma/migrations/<yyyymmddhhmmss>_<name>/migration.sql` as UTF-8 from Node, not with a shell redirect. Refuse any host that is not local. Do not use `migrate dev`: it stops when there is no interactive terminal, and it can offer to reset a database. If the installed Prisma names these flags differently, check `npx prisma migrate diff --help`.
6. Scripts: `"test": "vitest run"`, `"migrate:local": "node scripts/migrate-local.mjs"`.
7. `server/test/helpers.ts`: `resetDb()`, `makeUser()` returning `{ id, cookie }` (sign with `signToken`, cookie name `fintrack_token`), `makeAccount()`. State-changing requests need the header `X-Requested-With: fintrack`.
- Create the databases once: `docker compose up -d`, then `docker exec fintrack-postgres createdb -U fintrack fintrack_test` and the same for `fintrack_migrations`.
- **Done when:** one test of `GET /api/accounts` returns 401 without a cookie and 200 with one; setting `TEST_DATABASE_URL` to a non-local host makes the run fail before connecting.

### 1.2 One safe error response (F9)
In `mockStore.ts`, `handleDbError(err, res, defaultMsg)`:
- Log the full error on the server.
- `isDbConnectionError(err)`: **503**, `{ success: false, code: 'DB_UNAVAILABLE', message: "We can't reach your data right now. Try again in a moment." }`
- Otherwise: **500**, `{ success: false, message: defaultMsg + '. Please try again.' }`
- Remove `errorDetails` and never include `err.message`.

Also: `/api/health` returns 503 and `{ status: 'error', database: 'Unavailable', timestamp }`. Both `catch` blocks in `reviews.routes.ts` use `handleDbError`. The dashboard chip fallback text becomes `Database unavailable`.
- **Done when:** a test with a Prisma error containing the text `secret-host` never shows that text in any response.

### 1.3 Memory store only in development (F2, F4, N1)
In **every** `catch` below, the first line becomes:
`if (!canUseMockFallback(err)) return handleDbError(err, res, '<what failed>');`

| File | Handlers |
|---|---|
| `accounts.routes.ts` | GET `/` |
| `budgets.routes.ts` | DELETE plan, deactivate, GET and PUT `/budget-goals`, implement, GET and PUT `/user/savings-goal` |
| `reference.routes.ts` | all 14 `catch (_err)` blocks |
| `budget.orchestrator.ts` | list, create, update: `if (!canUseMockFallback(err)) throw err;`. The three routes that call it add try/catch with `handleDbError` |

For reference data writes, Prisma `P2002` returns 409 `That name is already used.` and `P2025` returns 404 `Not found.`

`PUT /budget-goals`: 
1. Validate first, 400 on failure: `groups` is an array of 1-20; each `name` is non-empty text; each `percentage` is a number from 0 to 100; each `categories` is an array of text; the total is within 0.01 of 100. Message for the total: `Your groups must add up to 100%.`
2. Upsert the goal, delete the old groups and create the new ones inside **one** `prisma.$transaction`.

`PUT /user/savings-goal`: reject anything that is not a number of 0 or more with 400 `Enter a goal of 0 or more.` Today invalid input silently becomes 0.
- **Tests:** for each route, make Prisma throw with `NODE_ENV=production` and expect 500 or 503, never 200 or 201. Fail the second group insert and confirm the old groups are intact. Totals of 99 and 101 are rejected; 33.33 + 33.33 + 33.34 is accepted.

### 1.4 Show load errors (N2)
New `src/app/shared/load-error.component.ts`, selector `app-load-error`: `role="alert"`, rose banner matching the existing error banners, `app-icon name="alert"`, input `message`, button `Try again`, output `retry`.

Add a `loadFailed` signal to dashboard, accounts, transactions, income, expenses, savings and budgets. When a main request fails, show the banner **instead of** totals and lists, never ₱0.00 or an empty state. Default text: `We couldn't load your data.`

In `budgets.component.ts` add `goalLoaded` and `savingsGoalLoaded`, true only after a successful response. `startEditGoal()` does nothing unless both are true, and the Edit button is disabled with the hint `Load your groups before editing.`
- **Done when:** with the API stopped, every page shows the banner and Edit Goal cannot open; Try again recovers once the API is back.

### Finish
- Docs: `platform`, `budget-goals`, `budget-plans`, `accounts`, `savings`, `references`, `reviews`, `server/directives/budgets.md`, and the "Offline fallback" line in `PRODUCT.md`.
- Deploy API and web together.
- **Opus review:** short. Focus on any `catch` that can still return success.
