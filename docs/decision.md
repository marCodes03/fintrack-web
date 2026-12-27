# Decision Log

Append-only record of every decision made in FinTrack. Required by `AGENTS.md` (Rule 1).

**How to add an entry:** append at the bottom with the next ID. Never edit or delete old entries. To reverse one, mark it `Superseded by D-xxx` and add a new entry.

```
## D-### — Title
- **Date:** YYYY-MM-DD
- **Status:** Accepted | Superseded by D-xxx
- **Context:** why this came up
- **Decision:** what was chosen
- **Alternatives:** what was rejected
- **Consequences:** trade-offs and follow-ups
- **Affected features:** links to docs/features/*.md
```

> D-001 to D-012 were reconstructed from the code, the git history, and the existing docs. Their dates are approximate. The migrations date the schema to 2026-07-27. Anything marked "inferred" was not stated by the team.

---

## D-001 — Angular standalone components with Signals
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Needed a frontend framework for a multi-page finance app.
- **Decision:** Angular 22 with standalone components, Signals for state, and no NgModules or NgRx.
- **Alternatives:** React or NgRx-based state (inferred; not documented).
- **Consequences:** Simple local state. Each page loads its own data through `ApiService`, so there is no shared cache.
- **Affected features:** all UI features

## D-002 — Express + Prisma + PostgreSQL backend
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Needed a typed, relational store with transactional balance updates.
- **Decision:** Node.js/Express in TypeScript, Prisma ORM, PostgreSQL 16. Routes are grouped by feature under `/api`.
- **Alternatives:** Not documented.
- **Consequences:** Balance changes use `prisma.$transaction`, so the ledger and balances stay consistent.
- **Affected features:** [platform](features/platform.md), [transactions](features/transactions.md)

## D-003 — Tailwind CSS 4 with dark-slate glassmorphism UI
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Visual identity for the app.
- **Decision:** Tailwind 4 with a dark-slate glassmorphism style (see `design.md`). Create and edit forms use slide-in panels ("sliders") instead of modals or separate pages.
- **Alternatives:** Not documented.
- **Consequences:** Consistent UX across features. Duplicate slider components per feature.
- **Affected features:** all UI features

## D-004 — In-memory mock store as database fallback ("self-annealing")
- **Date:** 2026-07 (inferred; documented in `server/directives/budgets.md`)
- **Status:** Accepted
- **Context:** The API should keep working when PostgreSQL is unreachable (for example Render/Supabase cold starts or no local DB).
- **Decision:** Every route catches Prisma errors and serves from `mockStore.ts`. Mock IDs are prefixed (`acc-mock-`, `tx-mock-`, and so on).
- **Alternatives:** Fail with 5xx.
- **Consequences:** The app stays usable offline. Data in fallback mode is lost on restart and not synced. Behavior can differ between DB and fallback paths. Reviews have no fallback.
- **Affected features:** all backend features, [platform](features/platform.md)

## D-005 — Three-layer pattern for budgets (directive / orchestration / execution)
- **Date:** 2026-07 (inferred)
- **Status:** Accepted (applied to budget plan list, create, and update only)
- **Context:** Separate the rules from the code that runs them.
- **Decision:** `server/directives/budgets.md` holds the SOP, `budget.orchestrator.ts` coordinates and handles fallback, and `budget.execution.ts` holds the Prisma calls.
- **Alternatives:** Handlers that call Prisma directly (used by every other feature).
- **Consequences:** Inconsistent structure across the backend. Delete, deactivate, and implement still live in the route file.
- **Affected features:** [budget-plans](features/budget-plans.md)

## D-006 — No server-side auth: client-held session and `userId` trust
- **Date:** 2026-07 (inferred)
- **Status:** Accepted (known risk)
- **Context:** Fast delivery of a first version.
- **Decision:** Login returns the user object, which the client keeps in `localStorage`. Requests pass `userId` as a query or body parameter. There are no tokens, no auth middleware, and no route guards.
- **Alternatives:** JWT or session cookies.
- **Consequences:** Any caller can read or write any user's data by passing a different `userId`. Needs replacing before handling real user data at scale.
- **Affected features:** [authentication](features/authentication.md), all API features

## D-007 — Passwords hashed with bcrypt, legacy plaintext upgraded on login
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** Passwords were stored and compared as plain text.
- **Decision:** Use `bcryptjs` (cost 10). New and changed passwords are hashed. Legacy plaintext rows still verify once, then are re-saved as a hash on login (`server/src/utils/password.ts`). No schema migration.
- **Alternatives:** argon2, or a one-off migration that hashes every row.
- **Consequences:** Users who never log in keep a plaintext password until they do.
- **Affected features:** [authentication](features/authentication.md)

## D-008 — Password reset by emailed 6-digit OTP, held in memory
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Users need a way to recover access.
- **Decision:** Generate a 6-digit OTP with `crypto.randomInt`, store it in a server `Map` with a 10-minute expiry and a 5-attempt cap, and send it with Nodemailer over SMTP. The forgot-password response returns `simulatedOtp` only when `NODE_ENV !== 'production'`.
- **Alternatives:** Signed reset links, or a DB table for OTPs.
- **Consequences:** OTPs are lost on restart. Production needs working SMTP. There is still no per-IP rate limiting.
- **Affected features:** [authentication](features/authentication.md)

## D-009 — Single ledger table for income, expense, savings, and transfers
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** All money movement needs one history and consistent balances.
- **Decision:** One `Transaction` table with `type` (`INCOME`, `EXPENSE`, `TRANSFER`, `SAVINGS`), `accountId`, and `toAccountId`. Income, Expenses, and Savings pages are filtered views. Account balances are stored values updated by each write and reversed on delete.
- **Alternatives:** Separate tables per type, or derive balances from the ledger.
- **Consequences:** Simple queries and one delete path. Stored balances can drift, and PUT does not re-adjust balances.
- **Affected features:** [transactions](features/transactions.md), [income](features/income.md), [expenses](features/expenses.md), [savings](features/savings.md)

## D-010 — Non-credit accounts cannot go negative; deleting an account requires zero balance
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Prevent invalid cash balances and orphaned money.
- **Decision:** Reject EXPENSE, TRANSFER, and SAVINGS-with-destination when the source is not `CREDIT` and the balance is too low. Block account deletion unless the balance is exactly 0. Manual balance edits create an `Adjustment` transaction so the ledger still explains the balance.
- **Alternatives:** Allow overdrafts, or cascade-delete transactions.
- **Consequences:** `CREDIT` accounts act as liabilities, and net worth subtracts them.
- **Affected features:** [accounts](features/accounts.md), [transactions](features/transactions.md)

## D-011 — Budget plan "implement" generates real transactions and allows one active plan
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Turn a plan into actual ledger entries for a period.
- **Decision:** Implementing a plan deactivates the user's other plans, marks this one active, and creates transactions for each item (descriptions `BP(<period>): <category>`). Transfer fees become separate `Transfer Fee` expenses. The plan `timeframe` is stored as a JSON string.
- **Alternatives:** Plans as planning-only data with manual entry.
- **Consequences:** Re-implementing a plan duplicates transactions. The `timeframe` JSON is flexible but unvalidated.
- **Affected features:** [budget-plans](features/budget-plans.md)

## D-012 — Budget goals as percentage groups; savings goal as a single user field
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Support goal tracking such as 50/30/20 and a monthly savings target.
- **Decision:** `BudgetGoal` has one row per user with `BudgetGoalGroup` rows (name, percentage, categories). `monthlySavingsGoal` lives on `User`. The dashboard compares target, budgeted, and actual percentages.
- **Alternatives:** Per-category limits.
- **Consequences:** Percentages are not validated to total 100.
- **Affected features:** [budget-goals](features/budget-goals.md), [savings](features/savings.md), [dashboard](features/dashboard.md)

## D-013 — Deployment on Vercel (web), Render (API), Supabase (DB)
- **Date:** 2026-07 (commit `d4213f4`: "update API service endpoints with the live Render URL")
- **Status:** Accepted
- **Context:** Needed hosted environments.
- **Decision:** Vercel for the Angular SPA (rewrite all paths to `index.html`), Render for the API, Supabase PostgreSQL for the DB. The API URL is hard-coded in the services and chosen by `window.location.origin` (`localhost` vs. production).
- **Alternatives:** Not documented.
- **Consequences:** No environment-file based config. Changing the API host means editing code.
- **Affected features:** [platform](features/platform.md)

## D-014 — Supabase connection pooling with `DATABASE_URL` + `DIRECT_URL`
- **Date:** 2026-07 (commit `bb9857c`)
- **Status:** Accepted
- **Context:** Supabase requires pooled connections for the app and a direct connection for migrations.
- **Decision:** Prisma datasource uses `url = DATABASE_URL` (pooled) and `directUrl = DIRECT_URL`. Documented in `DEPLOYMENT.md`.
- **Alternatives:** A single connection string.
- **Consequences:** Both variables must be set in every environment.
- **Affected features:** [platform](features/platform.md)

## D-015 — Database safeguards: no `db push`, additive migrations only
- **Date:** 2026-07 (commit `ed98b5e`: "database safeguards")
- **Status:** Accepted
- **Context:** Production holds real user data in Supabase.
- **Decision:** Adopt `.agents/skills/db-safeguard/SKILL.md`. Never use `prisma db push` on production or staging. Use `migrate dev` locally, review the SQL, and use `migrate deploy` in the pipeline. New required columns need a default or a staged rollout. Never wipe the database.
- **Alternatives:** Not documented.
- **Consequences:** Agents and developers must check migration SQL for `DROP` statements before applying.
- **Affected features:** [platform](features/platform.md)

## D-016 — Session auto-logout after 6 hours of inactivity
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** The session lives only in `localStorage`, so it needs an expiry.
- **Decision:** Track user activity events (throttled to 1 second) and log out after 6 hours without activity. Check every 10 seconds.
- **Alternatives:** Server-side session expiry.
- **Consequences:** Client-only. Can be bypassed by anyone who edits `localStorage`.
- **Affected features:** [authentication](features/authentication.md)

## D-017 — Dashboard uses the current calendar month and `expenseDate || date`
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Reports must reflect when money was actually spent, not when it was entered.
- **Decision:** Month totals filter on `expenseDate || date` within the current calendar month. Net worth includes savings by default and excludes credit by default, and both settings are user toggles in `localStorage`.
- **Alternatives:** The active plan's date range.
- **Consequences:** The dashboard ignores the active plan's start and end dates for actuals.
- **Affected features:** [dashboard](features/dashboard.md), [expenses](features/expenses.md)

## D-018 — Reference data as global DB tables
- **Date:** 2026-07 (inferred)
- **Status:** Accepted
- **Context:** Forms need consistent category and account-type lists.
- **Decision:** `RefIncomeCategory`, `RefExpenseCategory`, `RefSavingCategory`, and `RefAccountType` are global (not per user) and editable on `/references`. Deleting a category is blocked while any transaction uses it. The per-user `Category` model is unused.
- **Alternatives:** Hard-coded enums, or per-user categories.
- **Consequences:** One user's category edits affect everyone. `Category` is dead schema.
- **Affected features:** [references](features/references.md)

## D-019 — Docs structure and decision logging rule
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** Specs and decisions were scattered or missing, and `technical_design.md` had drifted from the code (for example the password hashing claim).
- **Decision:** Create `docs/features/<feature>.md` (one spec per feature, derived from the code) and `docs/decision.md` (this log). Add `AGENTS.md` with a mandatory rule that agents log every decision here and keep the specs in sync.
- **Alternatives:** Keep everything in `technical_design.md`.
- **Consequences:** Agents must update the docs with each change. `technical_design.md` stays as the user-story reference and may disagree with the code. The feature specs are the source of truth for current behavior.
- **Affected features:** all

## D-020 — Agents must clarify vague prompts with options, never assume
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** Guessing at ambiguous requests risks wrong or unwanted changes.
- **Decision:** Add `rules.md` (linked from `AGENTS.md`, Rule 4). If a prompt is vague, agents stop and ask with 2–4 concrete options, recommended first, and start no work until answered.
- **Alternatives:** Let agents pick a default and state their assumption.
- **Consequences:** More questions up front, fewer wrong changes. Specific, easily undone requests are still done without asking.
- **Affected features:** all

## D-021 — Adopt Impeccable context files; split design.md from architecture
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** `impeccable init` and `document` needed PRODUCT.md and a token-based DESIGN.md. `design.md` was an architecture doc with only a short UI section.
- **Decision:** Add `PRODUCT.md` (product truth) and rewrite `design.md` as the visual system ("The Calm Ledger", tokens from `src/styles.css`, plus `.impeccable/design.json`). Move stack, ER, API and security content to `docs/architecture.md`. Enable the Impeccable design hook.
- **Alternatives:** Overwrite `design.md` and drop the architecture content; keep architecture on top of the visual system.
- **Consequences:** `AGENTS.md` and `technical_design.md` still list `design.md` as the visual design reference, which now holds that. Architecture lives in `docs/architecture.md`. North Star blends three options the user picked.
- **Affected features:** all (UI)

## D-022 — Correct D-021: no stale design.md links; list new docs in AGENTS.md
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** D-021 said `AGENTS.md` and `technical_design.md` still pointed to `design.md` as the architecture reference. A check showed `AGENTS.md` already called it "visual design" (correct) and `technical_design.md` never referenced it.
- **Decision:** Leave those references as they are. Add `PRODUCT.md` and `docs/architecture.md` to the reference docs in `AGENTS.md`.
- **Alternatives:** Edit D-021 in place (rejected: the log is append-only).
- **Consequences:** The "Consequences" claim in D-021 about stale links is wrong; this entry supersedes it.
- **Affected features:** none

## D-021 — Local dev ports: web 4901, API 4902
- **Date:** 2026-11-19
- **Status:** Superseded by D-058
- **Context:** The default ports (4200, 3000) were already in use on the dev machine.
- **Decision:** Run the Angular app on 4901 (`ng serve --port 4901`) and the API on 4902 (`PORT` in `server/.env`). The localhost API URL in `api.service.ts` and `auth.service.ts` now points to 4902.
- **Alternatives:** Keep the defaults and free the ports.
- **Consequences:** Anyone running locally must use these ports. The production URL is unchanged.
- **Affected features:** [platform](features/platform.md)

## D-023 — Accessible accent tokens and a separate chart palette
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** The dashboard audit found light-mode accent text at about 2.5:1 (emerald/teal) and 3.6:1 (rose) on white, hard-coded Tailwind accent classes, and a chart palette that reused the emerald/amber money colors.
- **Decision:** In `src/styles.css`, darken the light-mode `--accent-*` tokens to at least 4.5:1 on card and subtle surfaces, lighten dark `--accent-rose`, darken light `--text-muted`, and add `--accent-teal`, `--accent-indigo`, `--on-accent` and `--chart-1..5`. The dashboard uses the tokens instead of `*-500` classes and `dark:` text overrides. Chart hues avoid emerald, amber and rose.
- **Alternatives:** Keep Tailwind `*-500` classes and only darken them per element; keep the old chart colors.
- **Consequences:** `--text-muted` changes app-wide (slightly darker in light mode). Other components still use hard-coded `*-500` accents and need the same migration. Light-mode emerald is now `#047857`.
- **Affected features:** [dashboard](features/dashboard.md)

## D-024 — Dashboard accessibility, table structure, touch targets and type floor
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** The dashboard audit found missing ARIA, flex on table cells, 14px checkbox targets and 9-11px text.
- **Decision:** Progress bars get `role="progressbar"`; the donut gets `role="img"` with a text label; emoji and arrow glyphs are `aria-hidden` and each transaction row names its type for screen readers. The table scroll region is focusable and labelled, headers have `scope="col"`, and cell layout moved to an inner div. Net-worth checkboxes have a 24px minimum target (44px on coarse pointers). All fixed 9-11px text now uses `text-xs` (13px floor from `styles.css`); money figures use `tabular-nums`. Pulse and hover-scale effects use `motion-safe:`.
- **Alternatives:** Keep fixed small sizes; leave motion to the global reduced-motion rule alone.
- **Consequences:** Emoji icons remain (a drawn icon set is a separate change). The global 0.01ms reduced-motion rule in `styles.css` is unchanged.
- **Affected features:** [dashboard](features/dashboard.md)

## D-025 — Dashboard headings, loading announcements and drawn icons
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** The second dashboard audit found no `<h1>`, stat titles as paragraphs, silent loading states, and emoji used as icons.
- **Decision:** Add a visually hidden `<h1>` and a `role="status"` loading message; make widget titles `<h2>`; set `aria-busy` on the stats, plan and table regions while loading. Replace emoji with inline stroke SVG icons (chart, info, briefcase, transfer, wallet, cart). Drop `transition-all` from static cards.
- **Alternatives:** Keep emoji; add an icon library dependency.
- **Consequences:** Icons are inline SVG with no new dependency; other pages still use emoji.
- **Affected features:** [dashboard](features/dashboard.md)

## D-026 — Dashboard mobile adaptation
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** Rendering the dashboard at 360, 768 and 1280px (headless Chrome, mocked API, touch emulation) showed the transactions table hiding the amount column off-screen at 360px, a cramped analytics header, and 20px-tall text links.
- **Decision:** Below `sm`, the Category and Date columns are hidden and shown as a muted line under the description, so the amount stays visible. Amounts never wrap. The analytics header stacks on narrow screens. The "Manage Plans", "Savings Page" and "View All" links get a 24px minimum height (44px on coarse pointers).
- **Alternatives:** Horizontal scroll for the whole table; card list on mobile.
- **Consequences:** No horizontal page overflow at 360, 768 or 1280px. Real-device touch and Safari remain untested.
- **Affected features:** [dashboard](features/dashboard.md)

## D-027 — Token-based accents on every page
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** The all-pages audit found about 790 hard-coded accent and white color classes outside the dashboard, light-mode contrast failures, and 10 mistyped classes (`text-emerald-505`, `dark:text-slate-955`, `text-amber-550` and similar) that generated no CSS.
- **Decision:** Every template now uses `accent-emerald|amber|rose|teal|indigo` and `text-on-accent` instead of raw `*-400/500/600` and `text-white`. Yellow maps to amber and blue to indigo. Hover on filled buttons is `hover:opacity-90`; `dark:` color overrides were removed. Typos were corrected to their intended values. Light-mode emerald is `#046c4e` and amber `#9a4506` so tinted badges stay at 4.5:1 or better.
- **Alternatives:** Keep Tailwind palette classes and darken per element.
- **Consequences:** A programmatic contrast check (headless Chrome, mocked API) found no failing text on 12 pages in light and dark. Sliders, modals and states that need interaction were not opened. Emoji, dialog semantics and `animate-in` classes are still open.
- **Affected features:** all (UI)

## D-028 — Shared inline-SVG icon component replaces emoji everywhere
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** After the dashboard, emoji and text glyphs (✅ ⚠️ 🗑️ ★ ➔ ⏮ and the menu, account, reference and budget-step icons) were still used as icons on every other page. They render differently per platform and are read aloud by screen readers.
- **Decision:** Add `IconComponent` (`<app-icon name="...">`, `src/app/components/icon/icon.component.ts`): a registry of static 24px stroke SVGs that inherits `currentColor` and font size, with `aria-hidden`. All templates use it. Emoji inside `<option>` labels were dropped, since options cannot hold SVG.
- **Alternatives:** An icon library dependency; inline SVG copied into each template.
- **Consequences:** No new dependency. New icons are added to the registry. Icon-only buttons still need accessible names (harden pass).
- **Affected features:** all (UI)

## D-029 — Own entrance-motion CSS, smaller logo, dark theme-color
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** `animate-in`, `fade-in`, `slide-in-from-right` and `zoom-in-95` are used about 80 times but Tailwind v4 does not generate them (they come from `tailwindcss-animate`, which is not installed), so overlays appeared instantly. `logo.png` was a 61KB 300px image shown at 32 to 64px.
- **Decision:** Define those classes in `src/styles.css` (one `enter` keyframe driven by CSS variables, exponential ease-out, duration from the existing `duration-*` class, default 250ms) and run them only under `prefers-reduced-motion: no-preference`. Resize `public/logo.png` to 128px (15KB). Add a dark `theme-color` next to the light one in `index.html`. The title and meta description in `index.html` were already set.
- **Alternatives:** Install `tailwindcss-animate`; remove the dead classes. Real multi-size favicon was offered and not chosen.
- **Consequences:** No new dependency and no template changes. `favicon.ico` is still the 61KB PNG.
- **Affected features:** all (UI)

## D-030 — Email verification before login
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** Anyone could register any email, including an unclaimed `ADMIN_EMAILS` address, and be treated as that person.
- **Decision:** Add `User.emailVerified` (migration `add_email_verified`, backfilled to `true` for existing users). Register emails an OTP and returns no session. `POST /auth/verify-email` verifies and logs in; login returns 403 `EMAIL_NOT_VERIFIED` until then. `requireAdmin` requires a verified email.
- **Alternatives:** Verify only for admin access; verification links instead of OTPs.
- **Consequences:** Production signup needs working SMTP. An attacker can register a victim's address unverified, but cannot log in as it; the owner can still recover it through forgot-password.
- **Affected features:** [authentication](features/authentication.md)

## D-031 — Session JWT in an httpOnly cookie, served first-party through Vercel
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** The JWT lived in `localStorage`, so any XSS could read and reuse it. The frontend (Vercel) and API (Render) are different sites, so a direct cross-site cookie would be a third-party cookie that Safari and some Chrome settings block.
- **Decision:** Login, verify-email and refresh set `fintrack_token` as an httpOnly, `SameSite=Lax` cookie (`Secure` in production). `vercel.json` rewrites `/api/*` to Render and the production `apiUrl` is `/api`, so the cookie is first-party. Local dev calls the API on the page's own host, which is same-site. CORS is credentialed with an explicit origin list. A state-changing request with the cookie must send `X-Requested-With: fintrack`. `requireAuth` also still accepts a Bearer header.
- **Alternatives:** Cross-site `SameSite=None` cookie with CSRF tokens (breaks on Safari); keep `localStorage`.
- **Consequences:** The rewrite and the client must deploy together. `TRUST_PROXY_HOPS` must match the real proxy count or rate limiting sees the wrong IP. There is still no server-side revocation: logout clears the cookie, but a copied token works until it expires (6h).
- **Affected features:** [authentication](features/authentication.md)

## D-032 — Accessible names, real favicon, targeted reduced motion
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** The all-pages audit found icon-only buttons with no accessible name, table headers without `scope`, a `favicon.ico` that was a renamed 61KB PNG, and a global reduced-motion rule that set every duration to 0.01ms (removing useful hover and focus feedback). Rendering the overlays also showed the budget plan step tabs overlapping, and the active tab carrying a conflicting muted text class.
- **Decision:** Close buttons, password show/hide toggles and star ratings get `aria-label` (toggles and stars also `aria-pressed`); every `<th>` has `scope="col"`. `favicon.ico` is now a real 16/32/48px ICO (6KB) with a 32px PNG link. Under reduced motion, animations stop (spinners keep turning) and transitions shorten to 120ms on color and opacity only. Step tabs use `grow shrink-0` so labels cannot overlap, and the stray muted class on the active tab was removed. Added `docs/ui-quality.md`.
- **Alternatives:** Keep the global 0.01ms rule; generate favicons with an image tool.
- **Consequences:** The confirm-delete modal could not be opened in the mocked render and was checked from source only.
- **Affected features:** all (UI)

## D-033 — 13px type floor, token classes, table-to-card layout on small screens
- **Date:** 2026-11-19
- **Status:** Accepted
- **Context:** The all-pages audit found `design.md` still listing a 12px label (and the full copy a 10px compact size) while the app enforces a 13px floor. Templates also mixed `text-[13px]`, `text-[var(--text-muted)]` and token classes, and the detector flagged 13px and 15px as off the type ramp. Wide tables forced sideways scrolling on phones.
- **Decision:** 13px (`text-xs`, the label step) is the smallest text; the label step in `design.md` is now 0.8125rem. Templates use `text-xs` and token classes (`text-text-muted`, `border-border-subtle`, `bg-surface-card`) instead of `text-[13px]` or `[var(--…)]`. The card amount is 14px bold to stay on the ramp. Below 1024px, tables tagged `card-table` render as cards (title and amount on top, details below, row menu in the corner). The detector's `rgb(0,0,0)` colour findings are treated as false positives because it cannot resolve CSS variables.
- **Alternatives:** Allow 12px labels; keep horizontally scrolling tables on phones; add 15px to the ramp.
- **Consequences:** Dense labels are slightly larger. New templates must use token classes. The table-to-card CSS depends on `data-cell` and `data-label` attributes in each table template.
- **Affected features:** all (UI)

## D-034 — Dashboard hierarchy, plain analytics wording, savings blue
- **Date:** 2026-11-20
- **Status:** Accepted
- **Context:** The dashboard critique found four equal KPI cards with empty space under three of them, jargon in the analytics block ("Denominator", "Progress to Goal 22% Achieved" on spending caps), a 4,000px page at 360px, duplicated category and date lines in the phone transaction cards, and savings teal that read almost the same as income emerald.
- **Decision:** Net worth is a full-width hero card (larger figure) with income, expenses and savings in a row beneath. The analytics block is titled "Spending vs your plan" with plain labels ("Spent so far", "Spending limit 22% used", "Savings target 55% reached"); on phones the per-group breakdown is collapsed behind a "Show breakdown by group" toggle. Phone transaction cards drop the duplicate inline category line and the 3rem right padding reserved for a kebab menu the dashboard does not have. `--accent-teal` changes to a sky blue (`#0369a1` light, `#38bdf8` dark) so savings is distinct from income; the token name stays `accent-teal`.
- **Alternatives:** Keep four equal cards; a new `accent-savings` token name (more edits across six components); show all analytics on phones.
- **Consequences:** The token was renamed `accent-teal` to `accent-sky` so its name matches its value; every use (savings, budgets, references) is now blue. The breakdown toggle appears below md, where the three-column grid begins. The phone page is about 2,900px tall instead of 4,000px.
- **Affected features:** dashboard, savings, budgets (UI)

## D-035 — Credit card balances are signed; net worth adds them
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Every balance write treats an account the same way: expenses lower it, income and payments raise it. The dashboard then subtracted `CREDIT` balances, so buying something on a card raised net worth when credit was included. The account form also did not say whether to enter a card's debt as a positive or negative number.
- **Decision:** A `CREDIT` balance is negative while money is owed. Net worth adds every signed balance. The account form asks for "Amount Owed" on cards and stores it as a negative balance, and the account card shows the positive amount with "owed". This replaces the net worth wording in D-010.
- **Alternatives:** Store debt as a positive number, which means reversing every balance write for cards in the transaction, budget plan and mock store code.
- **Consequences:** Cards that were entered as a positive debt need a one-time balance correction. Review them before correcting, because later card activity has already moved the stored number the other way.
- **Affected features:** [accounts](features/accounts.md), [dashboard](features/dashboard.md)

## D-036 — Transaction tables become cards below 768px instead of 1024px
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** The design system shows a table on tablets and cards only on phones, but D-033 switched at 1024px, so tablets got cards. On 360px phones, long account names in the savings, references and budget plan cards still forced sideways scrolling, and long titles broke in the middle of words.
- **Decision:** `card-table` switches at 768px. This replaces the 1024px breakpoint in D-033; the rest of D-033 stands. From 768px to 1023px cells use tighter side padding so every column fits. The tables in the budget plan drawer add `card-table-late` and stay as cards until 1024px, because the drawer is only two thirds of a tablet screen. In cards, long details wrap, and the amount moves under the title when both do not fit on one line.
- **Alternatives:** Keep 1024px and change the design system; make the budget plan drawer full width on tablets.
- **Consequences:** The rules in `src/styles.css` use a Tailwind `@custom-variant` (`card-rows`) so both breakpoints share one block. A new wide table should be checked at 768px.
- **Affected features:** [transactions](features/transactions.md), [income](features/income.md), [expenses](features/expenses.md), [savings](features/savings.md), [dashboard](features/dashboard.md), [references](features/references.md), [budget plans](features/budget-plans.md)

## D-037 — Mobile is an installable web app (PWA) in the current Angular app
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Marco wants FinTrack on a phone, and sign-in already works in the web app.
- **Decision:** Build mobile as a PWA inside the current Angular app, without Ionic.
- **Alternatives:** Capacitor now, a native app, Ionic.
- **Consequences:** One codebase and one deploy. No app store. Features that need a native shell wait.
- **Affected features:** all UI features

## D-038 — The mobile layout replaces the phone view below 768px
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** The current phone view is a squeezed desktop layout.
- **Decision:** Below 768px the app shows a mobile layout that replaces the phone view. Desktop is unchanged. This follows the 768px switch in D-036.
- **Alternatives:** Separate `/m` routes, a trial switch.
- **Consequences:** One phone layout to maintain.
- **Affected features:** all UI features

## D-039 — No offline use in v1; saves carry a request ID
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** The API has no duplicate protection, so a retried save can create a second record.
- **Decision:** No offline use in v1. Each save carries a request ID so a retry cannot duplicate it.
- **Alternatives:** A read-only cache, an offline queue.
- **Consequences:** Needs a connection. The request ID is added in Phase 2 with the ledger service.
- **Affected features:** [transactions](features/transactions.md), [accounts](features/accounts.md)

## D-040 — Mobile v1 views, activates and deactivates budget plans; create and edit stay on desktop
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** The plan form needs a full phone redesign.
- **Decision:** Mobile v1 can view, activate and deactivate a plan. Creating and editing a plan stay on desktop.
- **Alternatives:** View only, everything on mobile.
- **Consequences:** Phone users cannot build a plan yet.
- **Affected features:** [budget plans](features/budget-plans.md)

## D-041 — Edit or delete that would take a non-credit account below zero is blocked
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** D-010 blocks overdrawing on new transactions, but edits and deletes can reverse money and overdraw an account.
- **Decision:** An edit or delete that would take a non-credit account below zero is blocked, the same as a new transaction. This extends D-010.
- **Alternatives:** Warn and allow.
- **Consequences:** Some old records cannot be deleted until another is fixed first.
- **Affected features:** [transactions](features/transactions.md), [accounts](features/accounts.md)

## D-042 — A budget plan cannot create transactions twice for overlapping dates
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Activating the same plan again repeated every transaction. This amends D-011.
- **Decision:** Activating a plan is refused when it already created transactions for overlapping dates.
- **Alternatives:** Warn and allow.
- **Consequences:** Planned for Phase 3 (task 3.2).
- **Affected features:** [budget plans](features/budget-plans.md)

## D-043 — Accounts are archived, not deleted; a zero balance is still required
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Deleting an account broke the links needed to reverse its transactions. This amends D-010.
- **Decision:** Removing an account archives it. A zero balance is still required.
- **Alternatives:** Block delete and lock records.
- **Consequences:** Needs an archived flag on accounts (Phase 2).
- **Affected features:** [accounts](features/accounts.md)

## D-044 — Optional "Keep me signed in" for 30 days; a password change ends all sessions
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Daily phone use needed a sign-in every day. This amends D-016 and D-031.
- **Decision:** "Keep me signed in" is off by default and lasts 30 days when on. A password change ends all sessions.
- **Alternatives:** 6 hours only, 7 days for everyone.
- **Consequences:** Planned for Phase 5. The "no server-side session cancel" gap in [authentication](features/authentication.md) stays until then.
- **Affected features:** [authentication](features/authentication.md)

## D-045 — One app: each page loads data and picks a desktop or mobile layout; `server/` stays as it is
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Rules and calculations must be written once.
- **Decision:** Keep one Angular app. Each page is a container that loads data and picks a desktop or mobile layout. `server/` stays where it is.
- **Alternatives:** `apps/api`, `apps/web`, `apps/mobile`.
- **Consequences:** No monorepo move. Layout components are split from data loading.
- **Affected features:** all UI features

## D-046 — The in-memory store is used only outside production, and only when the database is unreachable
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** The in-memory store reported success for data that was lost. This amends D-004.
- **Decision:** Routes use the in-memory store only when `NODE_ENV` is not production and the database is unreachable. Anywhere else they return an error.
- **Alternatives:** Remove the store completely.
- **Consequences:** Auth and transaction routes already work this way. The rest are fixed in Phase 1.
- **Affected features:** [platform](features/platform.md), [accounts](features/accounts.md), [budget plans](features/budget-plans.md), [budget goals](features/budget-goals.md), [savings](features/savings.md), [references](features/references.md)

## D-047 — Server tests use Vitest and Supertest on a local `_test` database; local Postgres moves to port 5433
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** The API had no tests, and later phases change balances. A native PostgreSQL on this machine already holds port 5432, so Docker's `fintrack-postgres` could not be reached there.
- **Decision:** Add `vitest`, `supertest` and `@types/supertest` as dev dependencies of `server/`. Tests run only against a database on localhost or 127.0.0.1 whose name ends in `_test`; the setup throws otherwise. `npm run migrate:local` writes migrations against a local shadow database and replaces `migrate dev`. `docker-compose.yml` publishes Postgres on host port 5433.
- **Alternatives:** Jest; mocking Prisma; stopping the native Postgres; using the native Postgres for tests.
- **Consequences:** Run `docker compose up -d` and create `fintrack_test` and `fintrack_migrations` once. Any local `DATABASE_URL` that points at the Docker database must use port 5433. The plan's Float decision, previously D-047, is now D-048.
- **Affected features:** [platform](features/platform.md)

## D-048 — Honest errors: safe error body, validated budget groups, strict savings goal
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Phase 1 of the plan. Routes returned success after a failed save, `err.message` reached the browser, budget groups were saved in separate queries without a total check, and a failed load looked like an empty account.
- **Decision:** `handleDbError` logs the error and returns 503 `DB_UNAVAILABLE` or a generic 500, never `err.message`. `/api/health` returns 503 without details. Every route uses the in-memory store only when `canUseMockFallback` is true (D-046). `PUT /budget-goals` validates 1 to 20 groups, percentages from 0 to 100 and a total of 100 (within 0.01), and saves in one transaction. `PUT /user/savings-goal` rejects anything but a number of 0 or more. Reference writes return 409 for a duplicate name and 404 for a missing row. `GET /refs/recurrence-intervals`, which had no table, returns its fixed list. Pages show a load error with Try again instead of totals, and Edit Goal stays disabled until both goals loaded.
- **Alternatives:** Keep falling back silently; remove the recurrence-intervals route; allow Edit Goal with default groups.
- **Consequences:** An API or database outage is now visible in the UI instead of looking like empty data. Clients that sent a savings goal as text get a 400.
- **Affected features:** [platform](features/platform.md), [budget goals](features/budget-goals.md), [budget plans](features/budget-plans.md), [savings](features/savings.md), [references](features/references.md), [reviews](features/reviews.md), [accounts](features/accounts.md)

## D-049 — Ledger rules: one money path, patch edits, savings needs two accounts
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Phase 2. Editing a transaction did not move balances, edit forms could send wrong values, two requests could both pass the balance check, and renaming an account could record a fake adjustment.
- **Decision:** All balance changes go through `ledger.service.ts` (whole centavos, rows locked in ID order). A PUT validates only the fields it sends, and a value equal to the stored one is skipped, so a title-only edit can never fail on old data. A new SAVINGS record needs a source and a different destination account; one-account deposits are no longer accepted. An account PUT that changes the balance needs `expectedBalance`; a missing or different value gives 409 `BALANCE_CHANGED`. The adjustment record and the balance change are one transaction. Plan activation refuses archived accounts for now (the ledger takes over in Phase 3).
- **Alternatives:** Validate every field on every PUT; keep accepting one-account savings; let the last balance edit win.
- **Consequences:** An old open page that sends a changed balance without `expectedBalance` is refused until reloaded. Older one-account savings records stay but cannot be deleted (`UNLINKED`).
- **Affected features:** [transactions](features/transactions.md), [accounts](features/accounts.md), [savings](features/savings.md), [income](features/income.md), [expenses](features/expenses.md)

## D-051 — The API refuses transaction edits from pages that don't send a client version
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Phase 2 review. A page opened before the ledger release sends the second account in the list as the destination of a savings edit, whatever the record says. With the new API, a title-only edit then moves real money.
- **Decision:** `PUT /api/transactions/:id` needs the header `X-FinTrack-Client: 2` (sent by the web app's interceptor). Without it the API answers 409 `CLIENT_OUTDATED` ("This page is out of date. Reload it, then try again.") and changes nothing. Raise the number only when an older page could send harmful values.
- **Alternatives:** Accept old pages and rely on validation; detect the bad payload by comparing fields; version the URL.
- **Consequences:** Anyone with a tab open from before the release must reload before editing. Creating and deleting are not affected.
- **Affected features:** [transactions](features/transactions.md), [platform](features/platform.md)

## D-052 — A repeated request ID with different details is refused
- **Date:** 2026-12-23
- **Status:** Accepted
- **Context:** Extends D-039. A save went through but the reply was lost. The person changed the amount and saved again with the same request ID, and the API returned the first record, so the page said the new amount was recorded.
- **Decision:** A repeated `clientRequestId` with the same details returns the first record (200). With any different detail (type, title, category, amount, fee, accounts, expense type, date) it returns 409 `REQUEST_ID_REUSED` ("Your first save went through with different details. Check the list and edit that record instead."). The four transaction forms then ask their page to reload so the first record shows.
- **Alternatives:** Return the first record whatever the body says; create a second record; replace the first record.
- **Consequences:** A retry with changed details needs an edit of the first record. Closing and reopening the form gives a new request ID.
- **Affected features:** [transactions](features/transactions.md), [income](features/income.md), [expenses](features/expenses.md), [savings](features/savings.md)

## D-053 — The account form sends only the balance the person last saw as `expectedBalance`
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 2 review round 2. The account form compared the typed balance and built `expectedBalance` from the page's balance, which reloads in the background. Bank showed 100 when the form opened, a reload changed it to 80, and a rename then sent balance 100 with `expectedBalance` 80. The API accepted it, so the balance went back to 100 with a false income record.
- **Decision:** The form remembers the stored balance it was opened with (or last showed after a `BALANCE_CHANGED` reload) and uses only that for the "did the balance change" check and for `expectedBalance`. A balance that reloads in the background is never used. After `BALANCE_CHANGED` the form waits for the reloaded balance, then shows "Balance is now …" and uses it for the next save.
- **Alternatives:** Freeze the page's balance while a form is open; make the server ignore a balance equal to the one the client saw; refuse every save after any reload.
- **Consequences:** A save of a changed balance is refused with `BALANCE_CHANGED` if the account moved since the person last saw it, even when a reload already brought the new number to the page. A rename never moves money.
- **Affected features:** [accounts](features/accounts.md)

## D-054 — Plan activations are recorded, and a period can run once
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 3. Activating the same plan twice for the same dates doubled every transaction, and nothing recorded which transactions a run had created. D-042 decided that overlapping periods are refused; this entry says how.
- **Decision:** A new `BudgetPlanActivation` row is created for each run that records transactions, and each of those transactions points to it (`budgetPlanActivationId`). A new run is refused with 409 `PLAN_PERIOD_USED` when an earlier activation of the same plan overlaps the dates and still has at least one transaction. Deleting those transactions frees the period. `execute: false` creates no row. The migration backfills old runs: it links transactions titled `BP(...)` on a plan's current start date to one activation of that plan. Deleting a plan keeps its activations and transactions.
- **Alternatives:** Compare transaction titles and dates at run time; a unique index on (plan, dates); warn and allow.
- **Consequences:** A plan stores only its latest dates, so periods run before the release are not protected, and plans of one user that share a start date are not linked (the match would be a guess). The backfill only adds a table and a column and fills them.
- **Affected features:** [budget plans](features/budget-plans.md), [transactions](features/transactions.md)

## D-055 — Activation locks the plans and reads the plan inside the transaction
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 3. The old activation read the plan before its transaction and updated accounts in item order, so two requests (or an activation and a transfer in the opposite direction) could deadlock, and a plan edited during an activation could be half-applied.
- **Decision:** An activation locks all of the user's plans in id order (`FOR UPDATE`) first, then reads the plan and its items. Plan edit and delete take the same lock on their plan first. The whole entry list goes through the ledger in one call, so planned income can pay for planned expenses in any order, and the ledger locks accounts in id order. Transactions are inserted with `createMany` so a large plan stays inside the transaction time limit.
- **Alternatives:** Optimistic version check on the plan; one ledger call per item; advisory locks.
- **Consequences:** Two activations of one user queue. An edit or delete of a plan waits for a running activation of that user. The lock order is always plans, then accounts.
- **Affected features:** [budget plans](features/budget-plans.md)

## D-056 — Plan items are rounded to centavos, and unusable accounts are a plan problem
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 3. Old plan items may carry more than 2 decimals, and an item account may be archived, deleted or someone else's. The old code failed with a database error (N11).
- **Decision:** Every amount and fee is rounded to whole centavos before the ledger call and the rounded values are stored. An item that rounds to 0 is skipped; a negative amount gives 400 `PLAN_ITEM_INVALID`. If the default account in the request is archived the answer stays 409 `ACCOUNT_ARCHIVED`. If an item's own account is archived, deleted or someone else's, or a transfer or savings item has no different destination, the answer is 400 `PLAN_ACCOUNT_UNAVAILABLE` with the message `Choose an account for "<item>" in this plan, then activate it again.` A transfer fee stays a separate EXPENSE in category `Transfer Fee`.
- **Alternatives:** Skip unusable items; store unrounded values and let the ledger round; one error code for both cases.
- **Consequences:** The person fixes the plan and tries again. Nothing is saved on any such error.
- **Affected features:** [budget plans](features/budget-plans.md)

## D-057 — Budget plan forms are checked on the server
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 3 (3.4). Bad item amounts silently became 0, any text was accepted as a timeframe, and item accounts were not checked against the user.
- **Decision:** POST and PUT `/budget-plans` check the name (1-100 characters), that the timeframe is a JSON object as text, and each item: a valid type, a category, an amount of 0 or more with at most 2 decimals, an optional fee with the same rule, and accounts that belong to the user (archived ones allowed). PUT checks only the fields it sends. Messages: `Enter a plan name of 1 to 100 characters.`, `The plan timeframe is not valid.`, `The plan items are not valid.`, `Item <n>: choose Income, Expense, Savings or Transfer.`, `Item <n>: choose a category.`, `Item <n>: enter an amount of 0 or more, with up to 2 decimals.`, `Item <n>: enter a fee of 0 or more, with up to 2 decimals.`, and 404 `Account not found.`
- **Alternatives:** Round bad amounts silently; check only on activation.
- **Consequences:** An old page that sends an amount with 3 decimals now gets a message instead of a rounded plan.
- **Affected features:** [budget plans](features/budget-plans.md)

## D-058 — Local ports 3332 to 3334, and Docker runs the database, web and API
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** The local ports overlapped with another project of Marco's, and Docker ran only the database. This replaces the ports in D-021 and the 5433 in D-047.
- **Decision:** Database on 3332, web on 3333, API on 3334, with or without Docker. `docker compose up -d --build` starts all three. The Docker API uses settings written in `docker-compose.yml` and never reads `server/.env`, which may point to production. It runs outside production mode, so sign-up codes show on the page.
- **Alternatives:** Pass `server/.env` to the container; run the Angular dev server in Docker with live reload; keep Docker for the database only.
- **Consequences:** A `server/.env` used without Docker needs `PORT=3334`, and port 3332 in any URL for the Docker database. The Docker web app needs a rebuild after a code change. Render and Vercel are not affected.
- **Affected features:** [platform](features/platform.md)

## D-060 — A plan period ends before the same day of the next month
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 3 review. A day 1 to 30 plan opened in February got an end date of 2 March, so the March period (1 to 30 March) overlapped it and was refused by the server (D-054).
- **Decision:** The activation dialog caps the end date at the day before the same day of the next month, both when it opens and when the start date changes. The server overlap rule is unchanged.
- **Alternatives:** Loosen the server overlap rule; let the person fix the dates by hand.
- **Consequences:** February ends on 28 (or 29) February. Periods that were already shorter keep their dates.
- **Affected features:** [budget plans](features/budget-plans.md)

## D-050 — Keep Float for money, rounded to centavos on every write through the ledger
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 4 (F13). Money columns are `Float`. Marco was asked to choose between keeping Float and adding Decimal columns, and chose to keep Float.
- **Decision:** Money stays `Float`. Balances change only through the ledger service, which works in whole centavos and stores rounded values. Every money input is refused when it has more than 2 decimals. The savings goal now follows the same rule (400 `Enter a goal of 0 or more, with up to 2 decimals.`); Marco chose refusing over rounding.
- **Alternatives:** Decimal columns (new columns, a data copy and double writes; Prisma sends Decimal as text, which would break the web app's sums); rounding the savings goal silently.
- **Consequences:** Exact at this app's scale. Decimal can be added later if the app does heavy totals in SQL or handles amounts above about 10 trillion pesos. A savings goal already saved with extra decimals stays until edited.
- **Affected features:** [savings](features/savings.md), [budget plans](features/budget-plans.md)

## D-061 — The savings goal has the same maximum as other amounts
- **Date:** 2026-12-27
- **Status:** Accepted
- **Context:** Phase 4 review. A goal of 1,000,000,000 was refused with the message about decimals, which is wrong and confusing. Other money inputs already stop at 999,999,999.99.
- **Decision:** `PUT /user/savings-goal` refuses a goal above 999,999,999.99 with 400 `Enter a goal of 999,999,999.99 or less.`, checked before the decimals check. A request with no body answers 400 `Enter a goal of 0 or more.` instead of 500.
- **Alternatives:** No maximum for the goal; a different maximum.
- **Consequences:** One maximum for all money inputs.
- **Affected features:** [savings](features/savings.md)
