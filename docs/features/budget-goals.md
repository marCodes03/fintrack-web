# Feature: Budget Goals

**Code:** `budget-goals` routes in `server/src/routes/budgets.routes.ts`, UI in `src/app/components/budgets/*` and `dashboard/*`

## Purpose
Let a user split income into percentage groups (for example Necessity 50%, Leisure, Savings) and compare the plan and actual spending against those targets.

## Endpoints (`/api/budget-goals`)

| Method | Path | Rules | Errors |
|---|---|---|---|
| GET | `/` | Returns the signed-in user's goal with its groups, or `null` | 401 not signed in |
| PUT | `/` | Body `{ groups: [{ name, percentage, categories[] }] }`. Creates the goal if missing, deletes the old groups, then creates the new ones. | 400 no groups; 401 not signed in |

## Data
- `BudgetGoal { userId (unique) }` has many `BudgetGoalGroup { name, percentage, categories: string[] }`.
- One goal per user. A group with the category `Savings` maps to SAVINGS items and transactions.

## Behavior
- The dashboard's goal analytics compare each group's target percentage, budgeted percentage (active plan items in the group's categories divided by this month's income), and actual percentage (this month's transactions in those categories).
- The PUT validates first and returns 400 on failure: `groups` is an array of 1 to 20; each `name` is non-empty text; each `percentage` is a number from 0 to 100; each `categories` is an array of text; the total is within 0.01 of 100 (`Your groups must add up to 100%.`). The goal upsert, the delete of old groups and the creation of new ones run in one transaction, so a failure leaves the old groups intact.
- When the database fails the GET and PUT return 503 or 500 (see [platform](platform.md)), never an empty goal.
- The budgets page enables Edit only after both the groups and the savings goal loaded (`goalLoaded`, `savingsGoalLoaded`), so a failed load cannot open the form with default groups (N2).
