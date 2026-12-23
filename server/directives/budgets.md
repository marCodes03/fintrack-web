# Directive: Budget Operations

This SOP defines the expected behavior, validation, and fallbacks for FinTrack budget management.

## Goals
- Retrieve the signed-in user's budget plans.
- Create a new budget plan with list items.
- Update an existing budget plan transactionally (removing old items, saving new ones).
- Never report success for data that was not saved. The in-memory mock store is used only outside production and only when the database is unreachable (D-046). Any other failure is answered with the safe error response (503 or 500).

## Inputs & Schema

### Budget Plan Item Creation
- `type`: String (income, expense, transfer, etc.)
- `categoryName`: String
- `amount`: Number (must be non-negative)
- `accountId`: String (optional)
- `toAccountId`: String (optional)
- `transferFee`: Number (optional)

### Budget Plan Creation
- `name`: String (required)
- `timeframe`: String (required)
- The owner is the signed-in user from the session cookie, never a value in the body.
- `items`: Array of Budget Plan Items

## Execution Procedures
1. Validate inputs. If invalid, fail immediately with 400.
2. Attempt database operations within execution helper routines.
3. Assert query completeness. If database operations fail (e.g. Postgres disconnected), log the error. If `canUseMockFallback(err)` is true (not production, database unreachable), run the matching mock store action. Otherwise rethrow so the route answers with `handleDbError`.
4. Output standard response objects.
