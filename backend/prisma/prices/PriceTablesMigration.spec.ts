import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CARD_CONDITIONS } from '../../src/modules/collection/domain/value-objects/CardCondition';
import { CARD_LANGUAGES } from '../../src/modules/collection/domain/value-objects/CardLanguage';

// Migration tests that need no database (the backend CI has no PostgreSQL): they pin the price
// interface contract (ADR-019) in the SQL that `prisma migrate deploy` runs. The NULLS NOT DISTINCT
// clause and the CHECKs are written by hand and invisible to `prisma migrate diff`: dropping one
// must fail here. Their behaviour on a real database is in src/contracts/PriceUpsert.integration-spec.ts.

const MIGRATIONS_DIRECTORY = join(__dirname, '..', 'migrations');
const MIGRATION_NAME = '20261204120000_add_card_prices';

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIRECTORY, name, 'migration.sql'), 'utf-8');
}

function enumValues(sql: string, name: string): string[] {
  const match = new RegExp(`CREATE TYPE "${name}" AS ENUM \\(([^)]*)\\)`).exec(sql);
  if (!match) {
    throw new Error(`CREATE TYPE "${name}" not found`);
  }
  return match[1].split(',').map((value) => value.trim().replace(/'/g, ''));
}

describe('add_card_prices migration', () => {
  const sql = readMigration(MIGRATION_NAME);

  it('is part of the history and runs after the catalogue and the collections', () => {
    const names = readdirSync(MIGRATIONS_DIRECTORY)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();

    expect(names.indexOf(MIGRATION_NAME)).toBeGreaterThan(
      names.indexOf('20261106120000_add_collections'),
    );
  });

  it('creates card_prices, price_history and collect_logs and nothing else', () => {
    expect([...sql.matchAll(/CREATE TABLE "(\w+)"/g)].map((match) => match[1])).toEqual([
      'card_prices',
      'price_history',
      'collect_logs',
    ]);
    expect(sql).not.toMatch(/\bDROP\b/);
  });

  describe('upsert keys', () => {
    it('keeps one history point per price and per day', () => {
      expect(sql).toContain(
        'CONSTRAINT "price_history_pkey" PRIMARY KEY ("cardPriceId","recordedOn")',
      );
      expect(sql).toContain('"recordedOn" DATE NOT NULL');
    });

    it('generates the ids in the database, so a raw INSERT does not have to supply one', () => {
      expect(sql.match(/"id" UUID NOT NULL DEFAULT gen_random_uuid\(\)/g)).toHaveLength(2);
    });
  });

  describe('references', () => {
    it('requires a printing of that very card on every price', () => {
      expect(sql).toContain('"variantId" UUID NOT NULL,');
      expect(sql).toContain(
        'FOREIGN KEY ("cardId", "variantId") REFERENCES "variants"("cardId", "id") ON DELETE RESTRICT',
      );
    });

    it('first used the same states and languages as the cards in a collection', () => {
      const collections = readMigration('20261106120000_add_collections');

      expect(enumValues(collections, 'CardCondition')).toEqual([...CARD_CONDITIONS]);
      expect(enumValues(collections, 'CardLanguage')).toEqual([...CARD_LANGUAGES]);
      expect(sql).toContain('"condition" "CardCondition",');
      expect(sql).toContain('"language" "CardLanguage" NOT NULL,');
    });

    it('lists the outcomes of a collection', () => {
      expect(enumValues(sql, 'CollectStatus')).toEqual([
        'success',
        'error',
        'skipped',
        'cache_hit',
      ]);
    });
  });

  it.each([
    'card_prices_condition_or_grade',
    'card_prices_source_format',
    'card_prices_marketplace_format',
    'card_prices_gradingCompany_format',
    'card_prices_grade_scale',
    'card_prices_price_positive',
    'price_history_price_positive',
  ])('has the hand written constraint %s', (constraint) => {
    expect(sql).toContain(`ADD CONSTRAINT "${constraint}" CHECK`);
  });
});

describe('keep_native_price_currency migration', () => {
  const sql = readMigration('20261204140000_keep_native_price_currency');

  it('identifies a price by printing, source, market, marketplace, language, condition and grade', () => {
    expect(sql).toContain('DROP INDEX "card_prices_identity_key";');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "card_prices_identity_key" ON "card_prices"("variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany", "grade") NULLS NOT DISTINCT;',
    );
  });

  it('keeps the currency of the market instead of forcing euros', () => {
    expect(enumValues(sql, 'PriceMarket')).toEqual(['US', 'EU']);
    expect(sql).toContain('ALTER COLUMN "currency" DROP DEFAULT');
    expect(sql).toContain('DROP CONSTRAINT "card_prices_currency_eur"');
    expect(sql).toContain(
      `("market" = 'US' AND "currency" = 'USD') OR ("market" = 'EU' AND "currency" = 'EUR')`,
    );
  });

  it.each(['card_prices', 'price_history'])('adds the rolling averages to %s', (table) => {
    const alter = new RegExp(`ALTER TABLE "${table}" ADD[^;]*;`).exec(sql)?.[0] ?? '';

    for (const column of ['avg1d', 'avg7d', 'avg30d']) {
      expect(alter).toContain(`"${column}" DECIMAL(10,2)`);
    }
  });
});

describe('add_mint_and_aggregated_prices migration', () => {
  const sql = readMigration('20261206120000_add_mint_and_aggregated_prices');

  it('runs after the migrations that created and reworked the price tables', () => {
    const names = readdirSync(MIGRATIONS_DIRECTORY)
      .filter((name) => /^\d{14}_/.test(name))
      .sort();

    expect(names.indexOf('20261206120000_add_mint_and_aggregated_prices')).toBeGreaterThan(
      names.indexOf('20261204140000_keep_native_price_currency'),
    );
  });

  it('gives the prices their own condition enum, with MINT, and leaves the collections alone', () => {
    expect(enumValues(sql, 'PriceCondition')).toEqual(['MINT', ...CARD_CONDITIONS]);
    expect(sql).toContain('ALTER COLUMN "condition" TYPE "PriceCondition"');
    expect(sql).not.toContain('card_entries');
    expect(sql).not.toMatch(/"CardCondition"/);
  });

  it('keeps the values already written when the column changes type', () => {
    expect(sql).toContain('USING ("condition"::text::"PriceCondition")');
  });

  it('accepts a raw, a graded or an aggregated price, never half a grade', () => {
    const check = /ADD CONSTRAINT "card_prices_condition_or_grade" CHECK \(([\s\S]*?)\n\);/.exec(
      sql,
    )?.[1];

    expect(sql).toContain('DROP CONSTRAINT "card_prices_condition_or_grade"');
    expect(check).toContain(
      `("condition" IS NOT NULL AND "gradingCompany" IS NULL AND "grade" IS NULL)`,
    );
    expect(check).toContain(
      `("condition" IS NULL AND "gradingCompany" IS NOT NULL AND "grade" IS NOT NULL)`,
    );
    expect(check).toContain(
      `("condition" IS NULL AND "gradingCompany" IS NULL AND "grade" IS NULL)`,
    );
  });
});
