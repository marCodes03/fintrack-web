# Feature: Platform (health, fallback, deployment)

**Code:** `server/src/index.ts`, `server/src/mockStore.ts`, `server/src/prisma.ts`, `src/app/services/api.service.ts`, `DEPLOYMENT.md`, `docker-compose.yml`, `vercel.json`

## Stack
Angular 22 (standalone, Signals, Tailwind 4) → Express (TypeScript) → Prisma → PostgreSQL 16. Email through Nodemailer.

## Health
`GET /api/health` runs `SELECT 1`. It returns `status: ok` with a timestamp, or 503 with `{ status: 'error', database: 'Unavailable', timestamp }`. The error text is logged on the server and never returned. The dashboard shows the result.

## Fallback (self-annealing)
- Auth and transaction routes serve from the in-memory arrays in `mockStore.ts` only outside production and only when the database is unreachable (`canUseMockFallback` in `utils/dbErrors.ts`). Otherwise they return the error.
- The same rule now covers every route: `GET /api/accounts`, the budget plan, budget goal and savings goal routes, and the reference data routes (D-046). `GET /api/refs/recurrence-intervals` has no table and returns a fixed list.
- Mock data resets on restart and is never synced to the DB.
- `handleDbError` logs the full error on the server and returns a safe body, never `err.message`: 503 `{ success: false, code: 'DB_UNAVAILABLE', message: "We can't reach your data right now. Try again in a moment." }` when the database is unreachable, otherwise 500 `{ success: false, message: '<what failed>. Please try again.' }`.
- Mock IDs use prefixes: `user-mock-`, `acc-mock-`, `tx-mock-`, `bp-`, `bg-mock-`.

## API client
- `ApiService.apiUrl` is the single source of the base URL; `AuthService` and the auth interceptor read it. `localhost`/`127.0.0.1` uses `http://<hostname>:3334/api` (the server default port is 3000, so `server/.env` sets `PORT=3334`, see D-058). Anything else uses `/api`, which `vercel.json` rewrites to the Render API so the httpOnly session cookie stays first-party (D-031).

## Database and migrations
- Prisma with `DATABASE_URL` (pooled) and `DIRECT_URL` (direct, for migrations), for Supabase.
- Migrations: `init`, `add_reviews`, `add_email_verified` and `archive_accounts_and_request_ids` (adds `Account.archivedAt`, `Transaction.clientRequestId`, a unique index on `(userId, clientRequestId)` and date indexes; additive only).
- Safety rules: `.agents/skills/db-safeguard/SKILL.md`. No `db push` on production, and schema changes must be additive.
- Seed script: `server/prisma/seed.js`.
- Tests: `cd server && npm test` (Vitest + Supertest) against the local `fintrack_test` database. Start Postgres with `docker compose up -d postgres` (host port 3332) and create `fintrack_test` and `fintrack_migrations` once with `docker exec fintrack-postgres createdb -U fintrack <name>`. The setup refuses any non-local database (including a `host` or `hostaddr` URL parameter) and any name that is not letters, digits or underscores ending in `_test`. `migrate:local` does the same for a `..._migrations` shadow database. Write migrations with `npm run migrate:local -- <name>`, never `migrate dev` (D-047).

## Hosting
- Frontend: Vercel. `vercel.json` rewrites all paths to `index.html` (SPA).
- API: Render. Database: Supabase PostgreSQL. `docker-compose.yml` is for local use only: database on 3332, web on 3333, API on 3334 (D-058). `docker compose up -d --build` starts all three and rebuilds after a code change. It uses its own settings and never reads `server/.env`. The API applies the migrations and the seed on start, like Render. Sign-up codes show on the page, because no email is sent.

## Known gaps
- CORS is credentialed with an explicit origin list (`CORS_ORIGINS`). Any localhost port is also allowed outside production.
- Every route uses `requireAuth` except the sign-in, registration, email and password-reset endpoints and the reference-data reads. The user comes from the session cookie, never from a `userId` the client sends.
- API base URLs are hard-coded in the services.
