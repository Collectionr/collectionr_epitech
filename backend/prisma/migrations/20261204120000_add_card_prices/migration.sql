-- CreateEnum
CREATE TYPE "CollectStatus" AS ENUM ('success', 'error', 'skipped', 'cache_hit');

-- CreateTable
CREATE TABLE "card_prices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cardId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "marketplace" TEXT NOT NULL,
    "language" "CardLanguage" NOT NULL,
    "condition" "CardCondition",
    "gradingCompany" TEXT,
    "grade" DECIMAL(3,1),
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "price" DECIMAL(10,2) NOT NULL,
    "lowPrice" DECIMAL(10,2),
    "highPrice" DECIMAL(10,2),
    "saleCount" INTEGER,
    "median3d" DECIMAL(10,2),
    "median7d" DECIMAL(10,2),
    "median30d" DECIMAL(10,2),
    "url" TEXT,
    "scrapedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "card_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_history" (
    "cardPriceId" UUID NOT NULL,
    "recordedOn" DATE NOT NULL,
    "price" DECIMAL(10,2) NOT NULL,
    "lowPrice" DECIMAL(10,2),
    "highPrice" DECIMAL(10,2),
    "saleCount" INTEGER,
    "median3d" DECIMAL(10,2),
    "median7d" DECIMAL(10,2),
    "median30d" DECIMAL(10,2),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_history_pkey" PRIMARY KEY ("cardPriceId","recordedOn")
);

-- CreateTable
CREATE TABLE "collect_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cardId" UUID,
    "source" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'api',
    "status" "CollectStatus" NOT NULL,
    "errorMsg" TEXT,
    "startedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(6),

    CONSTRAINT "collect_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "card_prices_cardId_variantId_idx" ON "card_prices"("cardId", "variantId");

-- CreateIndex
-- Edited by hand (Prisma cannot declare NULLS NOT DISTINCT, PostgreSQL 15+): a raw price has no grading
-- columns and a graded price no condition. With the default (NULLs distinct) no two rows would ever
-- conflict, and every replay of a worker would insert a duplicate.
CREATE UNIQUE INDEX "card_prices_identity_key" ON "card_prices"("variantId", "source", "marketplace", "language", "condition", "gradingCompany", "grade") NULLS NOT DISTINCT;

-- CreateIndex
CREATE INDEX "collect_logs_startedAt_idx" ON "collect_logs"("startedAt");

-- CreateIndex
CREATE INDEX "collect_logs_cardId_startedAt_idx" ON "collect_logs"("cardId", "startedAt");

-- AddForeignKey
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_cardId_variantId_fkey" FOREIGN KEY ("cardId", "variantId") REFERENCES "variants"("cardId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_cardPriceId_fkey" FOREIGN KEY ("cardPriceId") REFERENCES "card_prices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collect_logs" ADD CONSTRAINT "collect_logs_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "cards"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Written by hand: the TCG workers write these tables in raw SQL, so the rules that make the unique key
-- and the amounts meaningful have to hold in the database.
-- A price is either raw (a condition) or graded (a company and a grade), never both, never neither.
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_condition_or_grade" CHECK (
    ("condition" IS NOT NULL AND "gradingCompany" IS NULL AND "grade" IS NULL)
    OR ("condition" IS NULL AND "gradingCompany" IS NOT NULL AND "grade" IS NOT NULL)
);
-- One spelling per code, or "PokeTrace" and "poketrace" (or "psa" and "PSA") would be two prices.
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_source_format" CHECK ("source" ~ '^[a-z][a-z0-9_]*$');
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_marketplace_format" CHECK ("marketplace" ~ '^[a-z][a-z0-9_]*$');
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_gradingCompany_format" CHECK ("gradingCompany" ~ '^[A-Z][A-Z0-9]*$');
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_grade_scale" CHECK ("grade" >= 0 AND "grade" <= 10);
-- Amounts are in euros (marketplace-scraper §7.2): a value left in dollars would be summed as euros.
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_currency_eur" CHECK ("currency" = 'EUR');
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_price_positive" CHECK ("price" > 0);
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_price_positive" CHECK ("price" > 0);
