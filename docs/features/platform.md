# Feature: Platform (health, fallback, deployment)

**Code:** `server/src/index.ts`, `server/src/mockStore.ts`, `server/src/prisma.ts`, `src/app/services/api.service.ts`, `DEPLOYMENT.md`, `docker-compose.yml`, `vercel.json`

## Stack
Angular 22 (standalone, Signals, Tailwind 4) → Express (TypeScript) → Prisma → PostgreSQL 16. Email through Nodemailer.

## Health
`GET /api/health` runs `SELECT 1`. It returns `status: ok` with a timestamp, or 500 with the error. The dashboard shows the result.

## Fallback (self-annealing)
- Auth and transaction routes serve from the in-memory arrays in `mockStore.ts` only outside production and only when the database is unreachable (`canUseMockFallback` in `utils/dbErrors.ts`). Otherwise they return the error.
- Some routes still fall back on any error, including in production: `GET /api/accounts`, the budget plan, budget goal and savings goal routes, and the reference data routes. They can report success for data that was not saved. Phase 1 of the implementation plan fixes this (D-046).
- Mock data resets on restart and is never synced to the DB.
- `handleDbError` returns the raw DB error message to the client with a 500, so errors are not masked.
- Mock IDs use prefixes: `user-mock-`, `acc-mock-`, `tx-mock-`, `bp-`, `bg-mock-`.

## API client
- `ApiService.apiUrl` is the single source of the base URL; `AuthService` and the auth interceptor read it. `localhost`/`127.0.0.1` uses `http://<hostname>:4902/api` (the server default port is 3000, so `server/.env` sets `PORT=4902`, see D-021). Anything else uses `/api`, which `vercel.json` rewrites to the Render API so the httpOnly session cookie stays first-party (D-031).

## Database and migrations
- Prisma with `DATABASE_URL` (pooled) and `DIRECT_URL` (direct, for migrations), for Supabase.
- Migrations: `init`, `add_reviews` and `add_email_verified`.
- Safety rules: `.agents/skills/db-safeguard/SKILL.md`. No `db push` on production, and schema changes must be additive.
- Seed script: `server/prisma/seed.js`.
- Tests: `cd server && npm test` (Vitest + Supertest) against the local `fintrack_test` database. Start Postgres with `docker compose up -d` (host port 5433) and create `fintrack_test` and `fintrack_migrations` once with `docker exec fintrack-postgres createdb -U fintrack <name>`. The setup refuses any non-local database or any name not ending in `_test`. Write migrations with `npm run migrate:local -- <name>`, never `migrate dev` (D-047).

## Hosting
- Frontend: Vercel. `vercel.json` rewrites all paths to `index.html` (SPA).
- API: Render. Database: Supabase PostgreSQL. `docker-compose.yml` is for local Postgres.

## Known gaps
- CORS is credentialed with an explicit origin list (`CORS_ORIGINS`). Any localhost port is also allowed outside production.
- Every route uses `requireAuth` except the sign-in, registration, email and password-reset endpoints and the reference-data reads. The user comes from the session cookie, never from a `userId` the client sends.
- API base URLs are hard-coded in the services.
