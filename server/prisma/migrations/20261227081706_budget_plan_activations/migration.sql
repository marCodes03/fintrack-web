-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "budgetPlanActivationId" TEXT;

-- CreateTable
CREATE TABLE "BudgetPlanActivation" (
    "id" TEXT NOT NULL,
    "createdDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "planName" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "budgetPlanId" TEXT,
    "userId" TEXT NOT NULL,

    CONSTRAINT "BudgetPlanActivation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BudgetPlanActivation_budgetPlanId_idx" ON "BudgetPlanActivation"("budgetPlanId");

-- CreateIndex
CREATE INDEX "Transaction_budgetPlanActivationId_idx" ON "Transaction"("budgetPlanActivationId");

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_budgetPlanActivationId_fkey" FOREIGN KEY ("budgetPlanActivationId") REFERENCES "BudgetPlanActivation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetPlanActivation" ADD CONSTRAINT "BudgetPlanActivation_budgetPlanId_fkey" FOREIGN KEY ("budgetPlanId") REFERENCES "BudgetPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetPlanActivation" ADD CONSTRAINT "BudgetPlanActivation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: link the transactions that old plan activations created.
-- A plan stores only its latest dates, so earlier periods are not protected.
-- Plans that share a start date with another plan of the same user are skipped, because the match would be a guess.
INSERT INTO "BudgetPlanActivation" ("id","planName","startDate","endDate","budgetPlanId","userId")
SELECT gen_random_uuid()::text, p."name", p."startDate", p."endDate", p."id", p."userId"
FROM "BudgetPlan" p
WHERE p."startDate" IS NOT NULL AND p."endDate" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "BudgetPlan" o WHERE o."userId" = p."userId" AND o."id" <> p."id" AND o."startDate" = p."startDate")
  AND EXISTS (SELECT 1 FROM "Transaction" t WHERE t."userId" = p."userId" AND t."date" = p."startDate" AND t."description" LIKE 'BP(%');

UPDATE "Transaction" t SET "budgetPlanActivationId" = a."id"
FROM "BudgetPlanActivation" a
WHERE t."userId" = a."userId" AND t."date" = a."startDate" AND t."description" LIKE 'BP(%';
