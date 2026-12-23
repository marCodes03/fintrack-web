# Phases 7 and 8

## Design gate 7 (before Phase 7, with Opus)
- [ ] **Marco decides how shares reach 100% on a phone (N8).** On the web, Savings is calculated from the monthly savings goal and Others takes what is left. The prototype changes every group freely in steps of 5. Recommended: keep the web rule. Savings and Others are read-only with a short explanation, other groups change in steps of 1 or 5, and the total is always 100%. Log as D-049
- [ ] Budget plan list and details, activation sheet, blocked activation, deactivate
- [ ] Savings goal editing
- [ ] Plan screen with no groups, no income, loading and failed

# Phase 7: Planning
Branch `phase-7-planning`. No new endpoints.

### 7.1 Share rules in one place
Move `enforceOthersGroup`, `onPercentageChange`, `getSavingsGoalPercentage`, `toggleCategoryInGroup` and the 100% check from `budgets.component.ts` into `src/app/services/budget-shares.ts` as pure functions. Desktop uses them with no visible change. Compare totals in hundredths of a percent, because `33.33 + 33.33 + 33.34` can miss an exact `=== 100`.
- **Tests:** totals always reach 100, no negative shares, renamed or missing Others group, savings goal above income.

### 7.2 Plan screen
`budgets-mobile.component`: donut, group cards, share editing under the agreed rule. Changes stay local until **Save**, with Cancel and a warning before leaving. Do not save on every tap. All limits come from `summarizeMonth`. If the goal did not load, editing is off (Phase 1, task 1.4).

### 7.3 Budget plans and savings goal
- List and details, with `Create and edit plans on a larger screen.`
- Activation sheet: start date, calculated end date, and the "Create the transactions too" choice. Before confirming, list what will be created and the effect on each account. Show `PLAN_PERIOD_USED`, `PLAN_ACCOUNT_UNAVAILABLE` and `INSUFFICIENT_BALANCE` inside the sheet.
- Share the date calculation with desktop. Test plans that run over a month end, such as day 25 to day 9, and February.
- Savings goal uses `PUT /user/savings-goal`.
- **Done when:** activating on a phone gives the same records and balances as on desktop; phone and desktop show the same figures.
- Docs: `budget-goals`, `budget-plans`, `savings`, `dashboard`.
- **Opus review:** short.

---

## Design gate 8 (before Phase 8, with Opus)
- [ ] Register, verify email, forgot password, change password on phones
- [ ] Offline message, update-ready message, install help for iPhone and Android
- [ ] **Marco supplies the logo at 512px or larger, or as SVG.** `public/logo.png` is only 128px, too small for app icons

# Phase 8: Finish and install
Branches `phase-8a-codes`, `phase-8b-install`.

### 8.1 Codes in the database (F6)
```prisma
model EmailOtp {
  id          String   @id @default(uuid())
  purpose     String   // verify | reset
  email       String
  codeHash    String
  expiresAt   DateTime
  attempts    Int      @default(0)
  createdDate DateTime @default(now())
  @@unique([purpose, email])
}
```
- Store HMAC-SHA256 of `purpose:email:code` with `JWT_SECRET`, never the code. Compare with `timingSafeEqual`.
- Issue: upsert, set attempts to 0, expiry 10 minutes, delete expired rows.
- Check: first add one attempt with `updateMany` where `attempts < 5` and `expiresAt > now`. If no row changed, the code is invalid. Then compare. This way simultaneous guesses cannot pass the limit.
- Use the code and make the change it allows (verify or new password) in one database transaction. Delete by ID and require one deleted row, so a code works once.
- In development without a database, keep the memory version.
- IP rate limits stay in memory while there is one API server. Note it in the spec.
- **Tests:** a code still works after a restart; expiry; the fifth and sixth wrong tries; 20 guesses at once; using a code twice; the response is the same for unknown emails.

### 8.2 Remaining screens
Build from the gate. Numeric keyboard and `autocomplete="one-time-code"` for codes, `new-password` for new passwords. Reuse the auth components' logic.

### 8.3 Install support
**New dependency:** `@angular/service-worker`, same version as the other Angular packages. Read the current Angular service worker guide first; do not work from memory.
- `public/manifest.webmanifest`: name and short name `FinTrack`, `start_url` and `scope` `/`, `display: standalone`, theme and background `#f8fafc`, icons 192, 512 and a maskable 512. Add a 180px `apple-touch-icon` to `index.html`.
- `ngsw-config.json`: cache app files only. **No `dataGroups`.** Exclude `/api/**` from `navigationUrls`. Financial data must never be cached on the phone.
- Register in production only. In `vercel.json`, send `Cache-Control: no-cache` for `ngsw.json` and `ngsw-worker.js`, and keep the `/api` rewrite first.
- Update banner: `A new version is ready.` with `Reload`. Never reload on its own, since a form may be open.
- Offline banner from `online`/`offline` events and failed requests: `You're offline. Connect to see and save your data.`
- **Done when:** after signing in and browsing, the browser's cache storage holds no `/api` response; after signing out, Back shows no balances; an update arrives without losing a form.

### 8.4 Final checks
- Installed on a real iPhone and a real Android phone: sign in, stay signed in, notch and home bar spacing, keyboard over sheets, light and dark.
- WCAG 2.1 AA with a screen reader, keyboard only, 200% text, and reduced motion.
- All phases' tests, on a copy of production data if Marco provides one.
- Docs: `authentication`, `platform`, `DEPLOYMENT.md`, `PRODUCT.md`, `design.md`.
- **Opus review: required** for 8.1 and the caching in 8.3.
