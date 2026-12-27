# FinTrack Architecture

Welcome to the FinTrack design specification. This document outlines the project's technical architecture, user interface design decisions, database models, and communication layers.

---

## 1. Technical Stack Overview

FinTrack is built as a modular modern web application divided into two primary directories:

```mermaid
graph TD
    A[Angular 22+ Frontend] -->|HTTP REST API| B[Express.js / Node.js Backend]
    B -->|Prisma Client ORM| C[PostgreSQL 16 Database]
    A -.->|LocalStorage Session| D[Client Session Auth]
```

### Frontend
- **Framework**: Angular 22+ (Standalone Components, Signals API)
- **Styling**: Tailwind CSS 4 with a curated dark-slate glassmorphism aesthetic.
- **Routing**: Angular Router configured with secure client-side navigation.

### Backend
- **Framework**: Node.js with Express.js REST APIs.
- **ORM**: Prisma ORM.
- **Language**: TypeScript compiling to native Node.js ES modules.

### Database
- **Engine**: PostgreSQL 16.

---

## 2. Database Design & Models

The database is managed using Prisma. Below is the Entity-Relationship (ER) model layout of the database schema:

```mermaid
erDiagram
    USER {
        string id PK
        string email UK
        string name
        string password
        float monthlySavingsGoal
    }
    ACCOUNT {
        string id PK
        string name
        string type
        float balance
        string currency
        string userId FK
    }
    TRANSACTION {
        string id PK
        string description
        float amount
        float transferFee
        string type
        string expenseType
        string category
        DateTime date
        string userId FK
        string accountId FK
        string toAccountId FK
        string budgetPlanActivationId FK
    }
    BUDGET_PLAN {
        string id PK
        string name
        string timeframe
        DateTime startDate
        DateTime endDate
        boolean isActive
        string userId FK
    }
    BUDGET_PLAN_ACTIVATION {
        string id PK
        string planName
        DateTime startDate
        DateTime endDate
        string budgetPlanId FK
        string userId FK
    }
    BUDGET_PLAN_ITEM {
        string id PK
        string type
        string categoryName
        float amount
        string budgetPlanId FK
    }
    BUDGET_GOAL {
        string id PK
        string userId FK
    }
    BUDGET_GOAL_GROUP {
        string id PK
        string name
        float percentage
        string[] categories
        string budgetGoalId FK
    }
    REVIEW {
        string id PK
        int rating
        string comment
        string userId FK
    }

    USER ||--o{ ACCOUNT : owns
    USER ||--o{ TRANSACTION : records
    USER ||--o{ BUDGET_PLAN : configures
    USER ||--o| BUDGET_GOAL : sets
    USER ||--o{ REVIEW : writes
    BUDGET_PLAN ||--|{ BUDGET_PLAN_ITEM : contains
    BUDGET_PLAN ||--o{ BUDGET_PLAN_ACTIVATION : runs
    BUDGET_PLAN_ACTIVATION ||--o{ TRANSACTION : creates
    USER ||--o{ BUDGET_PLAN_ACTIVATION : owns
    BUDGET_GOAL ||--|{ BUDGET_GOAL_GROUP : groups
```

**Money storage (D-050).** Money columns stay `Float`. Only `ledger.service.ts` writes an account balance after the account exists: it does the math in whole centavos and stores the rounded result, so errors do not build up (ten entries of 0.10 give exactly 1.00). Every money input (accounts, transactions, plan items and fees, savings goal) is refused when it has more than 2 decimals. Decimal columns are for later, only if the app needs heavy totals in SQL or amounts above about 10 trillion pesos.

---


## 4. REST API Routing Architecture

Modular Express routers mount under `/api`:

| Path prefix | Router file | Description |
|---|---|---|
| `/api/auth` | `auth.routes.ts` | Login, Registration, Password Resets |
| `/api/accounts` | `accounts.routes.ts` | CRUD endpoints for User Accounts & Balances |
| `/api/transactions`| `transactions.routes.ts`| Transaction logs, transfers, and savings records |
| `/api/reviews` | `reviews.routes.ts` | User reviews and rating submissions |
| `/api` | `budgets.routes.ts` | Budget Plans, plan activation (through the ledger), and Goal group structures |
| `/api/refs` | `reference.routes.ts` | Pre-seeded read-only lookup data (Categories, Account Types) |

---

## 5. Security & Session Integrity

1. **Authentication**: Login sets a signed JWT in an httpOnly cookie (`fintrack_token`, `SameSite=Lax`, `Secure` in production, 6h). `requireAuth` reads it and sets `req.userId`. The user is never taken from a `userId` the client sends, and every query is limited to that user. Each page's `ngOnInit` sends signed-out users to `/login`; there are no route guards.
2. **Session Persistence**: The page cannot read the cookie. Only the user object is kept in local storage (`fintrack_user`). The client refreshes the session every 30 minutes while active and signs out after 6 hours of inactivity. There is no server-side session cancel: logout only clears the cookie.
3. **Request Safety**: Passwords are bcrypt hashes. CORS is credentialed with an explicit origin list. A state-changing request that carries the cookie must send `X-Requested-With: fintrack`. Auth endpoints are rate limited per IP.
4. **Database Cascading**: Transactions, accounts, budgets, and reviews are bound to specific `User` records with cascade delete options.
