-- Two things PokeTrace gives that the first contract refused (ADR-019, checked with a free key):
--   * MINT is a raw state of its own, distinct from NEAR_MINT: writing it as NM mixed two prices. The
--     collections do not know MINT (CDC §3.1.4), so prices get their own enum instead of widening
--     CardCondition. The collections are untouched.
--   * Cardmarket's main price is an aggregate over every condition (AGGREGATED): it has neither a
--     condition nor a grade, which the first CHECK refused.
-- A new migration rather than an edit of 20261204120000 / 20261204140000, already applied to development
-- databases.

-- CreateEnum
CREATE TYPE "PriceCondition" AS ENUM ('MINT', 'NM', 'LP', 'MP', 'HP', 'DMG');

-- Written by hand: replaced below, and it must not stand in the way of the column type change.
ALTER TABLE "card_prices" DROP CONSTRAINT "card_prices_condition_or_grade";

-- AlterTable
-- The values already written are kept (NM stays NM). PostgreSQL rebuilds the unique index with its
-- NULLS NOT DISTINCT clause.
ALTER TABLE "card_prices" ALTER COLUMN "condition" TYPE "PriceCondition" USING ("condition"::text::"PriceCondition");

-- Written by hand: a price is raw (a condition), graded (a company AND a grade) or an aggregate of every
-- condition (none of the three). A company without a grade, or the reverse, is never valid.
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_condition_or_grade" CHECK (
    ("condition" IS NOT NULL AND "gradingCompany" IS NULL AND "grade" IS NULL)
    OR ("condition" IS NULL AND "gradingCompany" IS NOT NULL AND "grade" IS NOT NULL)
    OR ("condition" IS NULL AND "gradingCompany" IS NULL AND "grade" IS NULL)
);
