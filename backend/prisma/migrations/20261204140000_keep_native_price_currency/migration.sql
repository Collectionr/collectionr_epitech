-- A US price and a European price of a card are two different prices (PokeTrace gives USD for the US
-- market, EUR for the EU one): both are stored as given, nothing is converted before writing. A new
-- migration rather than an edit of 20261204120000, which is already applied to development databases.
-- No writer exists yet: `market` has no default on purpose, an unexpected row must make this fail.

-- CreateEnum
CREATE TYPE "PriceMarket" AS ENUM ('US', 'EU');

-- DropIndex
DROP INDEX "card_prices_identity_key";

-- AlterTable
ALTER TABLE "card_prices" ADD COLUMN     "avg1d" DECIMAL(10,2),
ADD COLUMN     "avg30d" DECIMAL(10,2),
ADD COLUMN     "avg7d" DECIMAL(10,2),
ADD COLUMN     "market" "PriceMarket" NOT NULL,
ALTER COLUMN "currency" DROP DEFAULT;

-- AlterTable
ALTER TABLE "price_history" ADD COLUMN     "avg1d" DECIMAL(10,2),
ADD COLUMN     "avg30d" DECIMAL(10,2),
ADD COLUMN     "avg7d" DECIMAL(10,2);

-- CreateIndex
-- Edited by hand, as in 20261204120000: without NULLS NOT DISTINCT every replay would insert a duplicate.
CREATE UNIQUE INDEX "card_prices_identity_key" ON "card_prices"("variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany", "grade") NULLS NOT DISTINCT;

-- Written by hand: replaces the euro-only rule. The currency is the one of the market, so a converted
-- amount cannot be written under the name of a market it does not come from.
ALTER TABLE "card_prices" DROP CONSTRAINT "card_prices_currency_eur";
ALTER TABLE "card_prices" ADD CONSTRAINT "card_prices_market_currency" CHECK (
    ("market" = 'US' AND "currency" = 'USD') OR ("market" = 'EU' AND "currency" = 'EUR')
);
