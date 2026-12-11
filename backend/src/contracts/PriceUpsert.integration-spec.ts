import { randomUUID } from 'node:crypto';
import { createIntegrationPrisma } from './IntegrationDatabase';

/**
 * COLLR-799: the price interface contract (ADR-019) against a REAL PostgreSQL (opt-in:
 * `npm run test:integration`). Everything is written in raw SQL, as the TCG workers do with psycopg,
 * following the templates of docs/database/schema-sql.md.
 */
const prisma = createIntegrationPrisma();

interface Printing {
  readonly cardId: string;
  readonly variantId: string;
}

interface PriceWrite extends Printing {
  readonly source?: string;
  readonly market?: string;
  readonly marketplace?: string;
  readonly language?: string;
  readonly condition?: string | null;
  readonly gradingCompany?: string | null;
  readonly grade?: number | null;
  readonly currency?: string;
  readonly price?: number;
  readonly lowPrice?: number | null;
  readonly saleCount?: number | null;
  readonly avg7d?: number | null;
}

async function upsertPrice(write: PriceWrite): Promise<string> {
  const {
    cardId,
    variantId,
    source = 'poketrace',
    market = 'EU',
    marketplace = 'cardmarket',
    language = 'en',
    condition = 'NM',
    gradingCompany = null,
    grade = null,
    currency = market === 'US' ? 'USD' : 'EUR',
    price = 45,
    lowPrice = null,
    saleCount = null,
    avg7d = null,
  } = write;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO card_prices
      ("cardId", "variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany",
       "grade", "currency", "price", "lowPrice", "saleCount", "avg7d")
    VALUES
      (${cardId}::uuid, ${variantId}::uuid, ${source}, ${market}::"PriceMarket", ${marketplace},
       ${language}::"CardLanguage", ${condition}::"PriceCondition", ${gradingCompany}::text,
       ${grade}::numeric, ${currency}, ${price}::numeric, ${lowPrice}::numeric, ${saleCount}::integer,
       ${avg7d}::numeric)
    ON CONFLICT
      ("variantId", "source", "market", "marketplace", "language", "condition", "gradingCompany", "grade")
    DO UPDATE SET
      "price" = EXCLUDED."price",
      "lowPrice" = EXCLUDED."lowPrice",
      "saleCount" = EXCLUDED."saleCount",
      "avg7d" = EXCLUDED."avg7d",
      "scrapedAt" = now(),
      "updatedAt" = now()
    RETURNING "id"`;
  return rows[0].id;
}

function upsertPoint(cardPriceId: string, day: string, price: number): Promise<number> {
  return prisma.$executeRaw`
    INSERT INTO price_history ("cardPriceId", "recordedOn", "price")
    VALUES (${cardPriceId}::uuid, ${day}::date, ${price}::numeric)
    ON CONFLICT ("cardPriceId", "recordedOn") DO UPDATE SET
      "price" = EXCLUDED."price",
      "updatedAt" = now()`;
}

async function seedCard(variantCodes: readonly string[]): Promise<{
  cardId: string;
  variantIds: string[];
}> {
  const key = randomUUID();
  const licence = await prisma.licenceTCG.create({ data: { slug: `it-${key}`, name: key } });
  const set = await prisma.cardSet.create({
    data: {
      licenceTCGId: licence.id,
      tcgdexId: `it-set-${key}`,
      nameEn: 'Integration set',
      officialCardCount: 1,
      totalCardCount: 1,
    },
  });
  const card = await prisma.card.create({
    data: {
      setId: set.id,
      tcgdexId: `it-card-${key}`,
      number: '1',
      nameEn: 'Integration card',
      category: 'Pokemon',
    },
  });
  const variantIds: string[] = [];
  for (const code of variantCodes) {
    const variant = await prisma.variant.create({
      data: { cardId: card.id, tcgdexVariantId: code, type: code, size: 'standard' },
    });
    variantIds.push(variant.id);
  }
  return { cardId: card.id, variantIds };
}

describe('price tables, written in raw SQL as the TCG workers do', () => {
  let printing: Printing;
  let reverse: Printing;

  const pricesOfCard = () =>
    prisma.cardPrice.findMany({ where: { cardId: printing.cardId }, orderBy: { price: 'asc' } });

  beforeEach(async () => {
    const card = await seedCard(['normal', 'reverse']);
    printing = { cardId: card.cardId, variantId: card.variantIds[0] };
    reverse = { cardId: card.cardId, variantId: card.variantIds[1] };
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('card_prices', () => {
    it('inserts a price without id nor timestamps, with the optional amounts left empty', async () => {
      const id = await upsertPrice(printing);

      const [row] = await pricesOfCard();
      expect(row.id).toBe(id);
      expect(row).toMatchObject({ lowPrice: null, median7d: null, avg7d: null, url: null });
      expect(row.scrapedAt).toBeInstanceOf(Date);
    });

    it.each([
      ['raw', {}],
      ['graded', { condition: null, gradingCompany: 'PSA', grade: 10 }],
    ])(
      'updates a %s price in place when a worker replays it: no duplicate',
      async (_, identity) => {
        const first = await upsertPrice({ ...printing, ...identity, price: 45, saleCount: 3 });
        const second = await upsertPrice({ ...printing, ...identity, price: 52.5 });

        const rows = await pricesOfCard();
        expect(second).toBe(first);
        expect(rows).toHaveLength(1);
        expect(rows[0].price.toNumber()).toBe(52.5);
        // The row is the latest snapshot: what the source no longer provides is cleared.
        expect(rows[0].saleCount).toBeNull();
      },
    );

    it('does not duplicate a price replayed concurrently', async () => {
      const ids = await Promise.all(Array.from({ length: 10 }, () => upsertPrice(printing)));

      expect(new Set(ids).size).toBe(1);
      await expect(pricesOfCard()).resolves.toHaveLength(1);
    });

    it('stores the French and the English price of a card separately', async () => {
      await upsertPrice({ ...printing, language: 'fr', price: 8 });
      await upsertPrice({ ...printing, language: 'en', price: 45 });

      const rows = await pricesOfCard();
      expect(rows.map((row) => [row.language, row.price.toNumber()])).toEqual([
        ['fr', 8],
        ['en', 45],
      ]);
    });

    it('keeps the US and the European price of a card apart, each in its own currency', async () => {
      await upsertPrice({ ...printing, market: 'EU', marketplace: 'cardmarket', price: 45 });
      await upsertPrice({ ...printing, market: 'US', marketplace: 'tcgplayer', price: 60 });

      const rows = await pricesOfCard();
      expect(rows.map((row) => [row.market, row.currency, row.price.toNumber()])).toEqual([
        ['EU', 'EUR', 45],
        ['US', 'USD', 60],
      ]);
    });

    it('stores French eBay sales as a French price of the US market, in dollars', async () => {
      const ebay = { ...printing, market: 'US', marketplace: 'ebay' };
      await upsertPrice({ ...ebay, language: 'fr', price: 610.5 });
      await upsertPrice({ ...ebay, language: 'en', price: 1100 });

      const rows = await pricesOfCard();
      expect(rows.map((row) => [row.language, row.currency, row.price.toNumber()])).toEqual([
        ['fr', 'USD', 610.5],
        ['en', 'USD', 1100],
      ]);
    });

    it('stores the rolling averages and replaces them on replay', async () => {
      await upsertPrice({ ...printing, avg7d: 44.2 });
      await upsertPrice({ ...printing, avg7d: 46.1 });

      const rows = await pricesOfCard();
      expect(rows.map((row) => row.avg7d?.toNumber())).toEqual([46.1]);
    });

    it('has no default currency: the worker has to state it', async () => {
      await expect(
        prisma.$executeRaw`
          INSERT INTO card_prices
            ("cardId", "variantId", "source", "market", "marketplace", "language", "condition", "price")
          VALUES (${printing.cardId}::uuid, ${printing.variantId}::uuid, 'poketrace', 'EU', 'cardmarket',
                  'en', 'NM', 45)`,
      ).rejects.toThrow(/currency|null value|not-null/i);
    });

    it('keeps apart two prices that differ by one part of their identity', async () => {
      await upsertPrice(printing);
      await upsertPrice(reverse);
      await upsertPrice({ ...printing, source: 'other_source' });
      await upsertPrice({ ...printing, marketplace: 'cardmarket_unsold' });
      await upsertPrice({ ...printing, market: 'US' });
      await upsertPrice({ ...printing, condition: 'LP' });
      const graded = { ...printing, condition: null };
      await upsertPrice({ ...graded, gradingCompany: 'PSA', grade: 10 });
      await upsertPrice({ ...graded, gradingCompany: 'PSA', grade: 9 });
      await upsertPrice({ ...graded, gradingCompany: 'BGS', grade: 9 });
      await upsertPrice({ ...graded, gradingCompany: 'BGS', grade: 9.5 });
      await upsertPrice({ ...printing, condition: 'MINT' });
      await upsertPrice({ ...printing, condition: null });

      await expect(pricesOfCard()).resolves.toHaveLength(12);
    });

    it('keeps the MINT price of a card apart from its Near Mint price', async () => {
      await upsertPrice({ ...printing, condition: 'NM', price: 45 });
      await upsertPrice({ ...printing, condition: 'MINT', price: 60 });

      const rows = await pricesOfCard();
      expect(rows.map((row) => [row.condition, row.price.toNumber()]).sort()).toEqual([
        ['MINT', 60],
        ['NM', 45],
      ]);
    });

    it('stores a price aggregated over every condition and updates it on replay: no duplicate', async () => {
      const aggregate = { ...printing, market: 'EU', marketplace: 'cardmarket', condition: null };
      const first = await upsertPrice({ ...aggregate, price: 12 });
      const second = await upsertPrice({ ...aggregate, price: 13.5 });

      const rows = await pricesOfCard();
      expect(second).toBe(first);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ condition: null, gradingCompany: null, grade: null });
      expect(rows[0].price.toNumber()).toBe(13.5);
    });

    it.each<[string, Partial<PriceWrite>, RegExp]>([
      [
        'both a condition and a grade',
        { gradingCompany: 'PSA', grade: 10 },
        /card_prices_condition_or_grade/,
      ],
      [
        'a company without a grade',
        { condition: null, gradingCompany: 'PSA' },
        /card_prices_condition_or_grade/,
      ],
      [
        'a grade without a company',
        { condition: null, grade: 10 },
        /card_prices_condition_or_grade/,
      ],
      [
        'a grade above 10',
        { condition: null, gradingCompany: 'PSA', grade: 11 },
        /card_prices_grade_scale/,
      ],
      [
        'a company in lower case',
        { condition: null, gradingCompany: 'psa', grade: 10 },
        /card_prices_gradingCompany_format/,
      ],
      ['a source with a capital', { source: 'PokeTrace' }, /card_prices_source_format/],
      ['an empty marketplace', { marketplace: '' }, /card_prices_marketplace_format/],
      ['dollars on the European market', { currency: 'USD' }, /card_prices_market_currency/],
      [
        'an amount converted to euros on the US market',
        { market: 'US', currency: 'EUR' },
        /card_prices_market_currency/,
      ],
      ['a third currency', { currency: 'GBP' }, /card_prices_market_currency/],
      ['an unknown market', { market: 'JP', currency: 'EUR' }, /PriceMarket/],
      ['a price of zero', { price: 0 }, /card_prices_price_positive/],
      ['a condition PokeTrace does not have', { condition: 'GOOD' }, /PriceCondition/],
      ['a language out of scope', { language: 'de' }, /CardLanguage/],
    ])('refuses %s', async (_, invalid, reason) => {
      await expect(upsertPrice({ ...printing, ...invalid })).rejects.toThrow(reason);
    });

    it('refuses a variant that is not a printing of the card', async () => {
      const other = await seedCard(['normal']);

      await expect(
        upsertPrice({ cardId: printing.cardId, variantId: other.variantIds[0] }),
      ).rejects.toThrow(/card_prices_cardId_variantId_fkey/);
    });

    it('refuses to delete a printing that has a price', async () => {
      await upsertPrice(printing);

      await expect(
        prisma.$executeRaw`DELETE FROM variants WHERE "id" = ${printing.variantId}::uuid`,
      ).rejects.toThrow(/card_prices_cardId_variantId_fkey/);
    });
  });

  describe('price_history', () => {
    const points = (cardPriceId: string) =>
      prisma.priceHistory.findMany({ where: { cardPriceId }, orderBy: { recordedOn: 'asc' } });

    it('keeps one point per day: a replay updates it, the next day adds one', async () => {
      const id = await upsertPrice(printing);

      await upsertPoint(id, '2027-01-10', 45);
      await upsertPoint(id, '2027-01-10', 47);
      await upsertPoint(id, '2027-01-11', 50);

      const rows = await points(id);
      expect(rows.map((row) => [row.recordedOn.toISOString(), row.price.toNumber()])).toEqual([
        ['2027-01-10T00:00:00.000Z', 47],
        ['2027-01-11T00:00:00.000Z', 50],
      ]);
    });

    it('keeps the history of the French price apart from the English one', async () => {
      const french = await upsertPrice({ ...printing, language: 'fr' });
      const english = await upsertPrice({ ...printing, language: 'en' });

      await upsertPoint(french, '2027-01-10', 8);
      await upsertPoint(english, '2027-01-10', 45);

      await expect(points(french)).resolves.toHaveLength(1);
      await expect(points(english)).resolves.toHaveLength(1);
    });

    it('refuses a point without its price, and a price of zero', async () => {
      await expect(upsertPoint(randomUUID(), '2027-01-10', 45)).rejects.toThrow(
        /price_history_cardPriceId_fkey/,
      );
      const id = await upsertPrice(printing);
      await expect(upsertPoint(id, '2027-01-10', 0)).rejects.toThrow(
        /price_history_price_positive/,
      );
    });

    it('refuses to delete a price that has a history', async () => {
      const id = await upsertPrice(printing);
      await upsertPoint(id, '2027-01-10', 45);

      await expect(
        prisma.$executeRaw`DELETE FROM card_prices WHERE "id" = ${id}::uuid`,
      ).rejects.toThrow(/price_history_cardPriceId_fkey/);
    });
  });

  describe('collect_logs', () => {
    const insertLog = (cardId: string | null, status: string): Promise<number> =>
      prisma.$executeRaw`
        INSERT INTO collect_logs ("cardId", "source", "status")
        VALUES (${cardId}::uuid, 'poketrace', ${status}::"CollectStatus")`;

    it.each(['success', 'error', 'skipped', 'cache_hit'])(
      'records a %s attempt with the id, the method and the start given by the database',
      async (status) => {
        await insertLog(printing.cardId, status);

        const rows = await prisma.collectLog.findMany({ where: { cardId: printing.cardId } });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ status, method: 'api', finishedAt: null });
        expect(rows[0].startedAt).toBeInstanceOf(Date);
      },
    );

    it('accepts an attempt that is not about one card, and refuses an unknown status', async () => {
      await expect(insertLog(null, 'skipped')).resolves.toBe(1);
      await expect(insertLog(null, 'pending')).rejects.toThrow(/CollectStatus/);
    });

    it('keeps the trace when the card is deleted', async () => {
      const card = await seedCard([]);
      await insertLog(card.cardId, 'error');
      const [log] = await prisma.collectLog.findMany({ where: { cardId: card.cardId } });

      await prisma.card.delete({ where: { id: card.cardId } });

      await expect(prisma.collectLog.findUnique({ where: { id: log.id } })).resolves.toMatchObject({
        cardId: null,
      });
    });
  });
});
