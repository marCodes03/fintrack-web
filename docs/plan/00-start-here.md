# FinTrack implementation plan: start here

Written 2026-12-23 against commit `0a871e5` plus the uncommitted D-035 and D-036 changes. Planned with Opus, to be carried out with Sonnet.
Background: `claude/mobile-app-and-fixes-handoff.md`. Where this plan and the handoff differ, follow this plan.

## 1. How to work
1. One new Sonnet chat per phase. It reads this file, `AGENTS.md`, `rules.md`, and that phase's file. Nothing else up front.
2. Work through the tasks in order. Each task lists files, steps and a "Done when" check. One commit per task.
3. At the phase's **Opus review** line, stop. Start an Opus chat with only the diff and the phase file (prompt in section 8).
4. Fix the review findings with Sonnet, then merge, deploy, and update the table in section 2.

Run the work where Node, git and Docker run directly on Marco's computer. A sandboxed shell on the mounted folder has no Docker, no installed packages, and leaves `.lock` files behind when git commits.

## 2. Status
| Phase | File | Can start | Opus review | Status |
|---|---|---|---|---|
| 0 Clean base | `phase-0-1.md` | Now | No | Done on branch `phase-0-clean-base`, not merged. F15 not reproduced (see 0.2) |
| 1 No false success | `phase-0-1.md` | After 0 | Short | Done on branch `phase-1-honest-errors` (built on `phase-0-clean-base`), not merged or deployed. Opus review passed (2026-12-27) |
| 2 Correct balances | `phase-2.md`, `code-ledger.md` | After 1 | **Required** | Done on branch `phase-2-balances` (built on `phase-1-honest-errors`), not merged or deployed. Opus review passed (2026-12-27). Manual UI pass not done. Logged as D-049 |
| 2 fixes | `phase-2-fixes.md` | After 2 | **Required** (A1 to A4, and the account form fix D-053) | Done on branch `phase-2-fixes` (built on `phase-2-balances`), including the round 2 review fixes (D-053). Not merged or deployed. Opus re-review passed (2026-12-27). Manual pass and release steps (section E) are Marco's |
| 3 Safe plan activation | `phase-3-4.md` | After 2 | **Required** | Done on branch `phase-3-activation` (built on `phase-2-fixes`), not merged or deployed. Has a migration: Marco takes a backup first. Opus review found no blockers; its three fixes (period end in February, dialog closing while saving, NUL guards) are done on the branch, Docker setup is D-058, period end rule is D-060. Opus re-review passed (2026-12-27). Decisions D-054 to D-058 and D-060 |
| 4 Centavo check | `phase-3-4.md` | After 3 | Short | Done on branch `phase-4-centavos` (built on `phase-3-activation`), not merged or deployed. No schema or data change. Marco chose Float (D-050). Local 4.2 query found no rows; the production run is Marco's, after the backup. Opus review passed (2026-12-27) |
| 5 Mobile shell, sign-in, Home | `phase-5-6.md` | After 4 + design gate 5 | **Required** (sign-in part) | Blocked on design |
| 6 Daily use | `phase-5-6.md` | After 5 + design gate 6 | Short | Blocked on design |
| 7 Planning | `phase-7-8.md` | After 6 + design gate 7 | Short | Blocked on design |
| 8 Finish and install | `phase-7-8.md` | After 7 + design gate 8 | **Required** (codes and caching) | Blocked on design |

## 3. Rules for the implementing chat
- Do the task as written. Do not refactor nearby code, rename things, add libraries, or restyle.
- **Stop and ask Marco, with 2-4 options, when:** the code does not match what the task describes; a check fails twice for the same reason; a step would delete or rewrite existing data; a design detail is missing; or a new dependency seems necessary.
- Never weaken, skip or delete a test to make it pass.
- Never read, print or edit `server/.env`. It may point to Supabase.
- Never run `prisma migrate dev`, `migrate reset` or `db push` with the normal `.env`. Use `npm run migrate:local` (Phase 1, task 1.1). `migrate dev` can offer to reset the database it points to.
- Every migration is additive. Read the SQL before committing. `DROP`, `ALTER COLUMN ... TYPE` or `SET NOT NULL` means stop.
- Render runs `prisma migrate deploy` on start, so **deploying the API applies migrations**. Marco takes a Supabase backup before each deploy that has one.
- `git diff` shows about 141 files because of line endings. Use `git diff --ignore-space-at-eol --stat`. Stage files by name, never `git add -A` or `git commit -a`. Keep each file's existing line endings.
- Branch per phase: `phase-<n>-<short-name>`. Do not push, merge or deploy unless Marco asks.
- UI: tokens from `src/styles.css`, no hex values in templates, 13px minimum text, 44px touch targets on phones, `<app-icon>` and never emoji, both themes. Money uses `<app-amount>` or the `maskedAmount` pipe, so "hide amounts" keeps working.
- Emerald = money in or good, rose = money out or destructive, amber = attention, sky = savings.
- Money messages use the text in this plan exactly.

## 4. Checks to run before every commit
```
npm run build            # repo root
npx ng test --watch=false
cd server && npm run build && npm test     # npm test exists from Phase 1 on
```

## 5. Decisions to add to docs/decision.md
Append with the template in that file, dated the day they are logged. D-021 exists twice; leave it. The next free ID was D-037.

| ID | Decision | Why | Rejected |
|---|---|---|---|
| D-037 | Mobile is an installable web app (PWA) in the current Angular app, without Ionic | One codebase, login already works | Capacitor now, native app, Ionic |
| D-038 | The mobile layout replaces the phone view below 768px. Desktop is unchanged | One phone layout to maintain | Separate `/m` routes, trial switch |
| D-039 | No offline use in v1. Saves carry a request ID so a retry cannot duplicate | The API had no duplicate protection | Read-only cache, offline queue |
| D-040 | Mobile v1 views, activates and deactivates budget plans. Create and edit stay on desktop | The plan form needs a full phone redesign | View only, everything |
| D-041 | An edit or delete that would take a non-credit account below zero is blocked. Extends D-010 | Same rule everywhere | Warn and allow |
| D-042 | A budget plan cannot create transactions twice for overlapping dates. Amends D-011 | Repeating it doubled every transaction | Warn and allow |
| D-043 | Accounts are archived, not deleted. Zero balance still required. Amends D-010 | Deleting broke the links needed to reverse transactions | Block delete, lock records |
| D-044 | Optional "Keep me signed in" for 30 days, off by default. A password change ends all sessions. Amends D-016 and D-031 | Daily phone use needed a sign-in every day | 6 hours only, 7 days for all |
| D-045 | One app. Each page is a container that loads data and picks a desktop or mobile layout. `server/` stays as it is | Rules and calculations are written once | `apps/api`, `apps/web`, `apps/mobile` |
| D-046 | The in-memory store is used only outside production, and only when the database is unreachable. Amends D-004 | It reported success for data that was lost | Remove it completely |
| D-050 | Keep `Float` for money, but round to centavos on every write through one ledger service | Exact at this scale, without a risky migration. **Marco to confirm in Phase 4** | Decimal columns |

Log D-037 to D-046 in Phase 0. Log D-050 in Phase 4 (D-047 to D-049 were used in Phases 1 and 2).

## 6. Every known problem and where it is fixed
| # | Problem | Task |
|---|---|---|
| F1 | Editing a transaction does not move balances | 2.4 |
| F2 | Saving goals reports success when it failed | 1.3 |
| F3 | Amounts are not checked | 2.4 |
| F4 | Accounts fall back to an empty list | 1.3 |
| F5 | Activating a plan twice duplicates everything | 3.2 |
| F6 | Codes live in memory | 8.1 |
| F7 | All transactions load at once | 6.1 |
| F8 | Percentages are wrong with no income | 5.3 |
| F9 | Raw database errors reach the client | 1.2 |
| F10, F11 | Missing `border-strong`, invisible dark borders | 5.1 |
| F12, F15 | Failing starter test, 2px overflow at 1024px | 0.2 |
| F13 | Money stored as `Float` | 2.3, 4.1 |
| F14 | Two requests can both pass the balance check | 2.3 |
| N1 | Same false success on budget plans, savings goal and reference data | 1.3 |
| N2 | If goals fail to load, Edit shows defaults and saving replaces the real groups | 1.4 |
| N4 | Deleting a savings transfer whose destination was deleted moves money the wrong way | 2.3, 2.5 |
| N5 | Renaming an account resends its balance and can record a fake adjustment | 2.5 |
| N6 | Default dates use UTC, so before 8am in Manila they are yesterday | 2.1 |
| N7 | The API ignores edits to type, destination, fee and expense type, but reports success | 2.4 |
| N8 | Web Savings share comes from the savings goal; the prototype lets you edit it freely | Design gate 7 |
| **N9** | **Edit on the Transactions page opens a blank form. Saving replaces the account, category and date with defaults** | **2.1** |
| N10 | Edit on the Savings page shows the wrong destination account | 2.1 |
| N11 | A plan item whose account was deleted makes activation fail with a database error | 3.2 |

N9 and N10 must ship before or together with F1. After F1, a form showing the wrong account would move real money.

## 7. Prompt for each Sonnet chat
```
Read AGENTS.md, rules.md, then 00-start-here.md and <phase file> from the plan folder.
Do Phase <n>, task by task, exactly as written. Follow the rules in section 3.
Before editing, open each file the task names and confirm it still matches the description.
After each task: run its "Done when" checks, show me the real output, and commit only the files you changed.
If anything does not match the plan, stop and ask me with options. Do not improvise.
At the end: update the docs the phase lists and the status table, then list what you could not verify.
```

## 8. Prompt for each Opus review
```
Review the diff of branch phase-<n>-... against main. Read only the diff, <phase file> and files needed to judge it.
Check: every "Done when" item, the balance rules, user ownership on every query, error paths, and migrations being additive.
List problems by severity, with file, line and fix. Do not rewrite the code.
```
