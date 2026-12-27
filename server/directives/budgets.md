# Directive: Budget Operations

This SOP defines the expected behavior, validation, and fallbacks for FinTrack budget management.

## Goals
- Retrieve the signed-in user's budget plans.
- Create a new budget plan with list items.
- Update an existing budget plan transactionally (removing old items, saving new ones).
- Never report success for data that was not saved. The in-memory mock store is used only outside production and only when the database is unreachable (D-046). Any other failure is answered with the safe error response (503 or 500).

## Inputs & Schema

### Budget Plan Item Creation
- `type`: INCOME, EXPENSE, SAVINGS or TRANSFER
- `categoryName`: String (required, up to 100 characters)
- `amount`: Number, 0 or more, at most 2 decimals
- `accountId`: String (optional, must be the user's)
- `toAccountId`: String (optional, must be the user's)
- `transferFee`: Number (optional, 0 or more, at most 2 decimals)

### Budget Plan Creation
- `name`: String (required, 1-100 characters)
- `timeframe`: JSON object as text (required)
- The owner is the signed-in user from the session cookie, never a value in the body.
- `items`: Array of Budget Plan Items

## Execution Procedures
1. Validate inputs. If invalid, fail immediately with 400.
2. Attempt database operations within execution helper routines.
3. Assert query completeness. If database operations fail (e.g. Postgres disconnected), log the error. If `canUseMockFallback(err)` is true (not production, database unreachable), run the matching mock store action. Otherwise rethrow so the route answers with `handleDbError`.
4. Output standard response objects.

## Plan activation
Activation goes through `activateBudgetPlan()` and the ledger service, never through direct balance updates.
1. Check the dates and the default account before the database transaction.
2. In one transaction: lock all of the user's plans in id order, then read the plan and its items.
3. Refuse an overlapping period that still has transactions (409 `PLAN_PERIOD_USED`).
4. Round amounts and fees to centavos, skip items that round to 0, refuse unusable item accounts (400 `PLAN_ACCOUNT_UNAVAILABLE`).
5. Create the activation, apply the whole list through the ledger once, insert the transactions with `createMany`, then switch the other plans off.
6. Plan edit and delete take the same plan lock first.
