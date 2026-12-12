import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { Card } from '../../src/modules/catalogue/domain/entities/Card';
import type { CardSearchResult } from '../../src/modules/catalogue/domain/entities/CardSearchResult';
import { CardCatalogueSearch } from '../../src/modules/catalogue/domain/value-objects/CardCatalogueSearch';
import type { CardCatalogueSearchProps } from '../../src/modules/catalogue/domain/value-objects/CardCatalogueSearch';
import { CardNameSearch } from '../../src/modules/catalogue/domain/value-objects/CardNameSearch';
import { PrismaCardRepository } from '../../src/modules/catalogue/infrastructure/repositories/PrismaCardRepository';
import { seedCatalogue } from './SeedCatalogue';

/**
 * The catalogue against a REAL PostgreSQL: what the other specs cannot prove with a doubled Prisma
 * (the migration, the upsert contract of the TCG microservice, the seed on a real database, the SQL
 * the repository generates). The backend CI has no PostgreSQL, so this suite is skipped unless
 * CATALOGUE_TEST_DATABASE_URL is set. It refuses a database whose name does not say it is
 * disposable, and one that holds anything but the seeded catalogue. To run it, on a throwaway
 * database (never a shared or personal one):
 *
 *   DATABASE_URL=<url> npm run prisma:migrate:deploy
 *   NODE_OPTIONS=--experimental-vm-modules CATALOGUE_TEST_DATABASE_URL=<url> npx jest prisma/catalogue/CatalogueDatabase
 *
 * The Node option is needed because the Prisma 7 client loads its query engine with a dynamic
 * import, which Jest only allows with it (PowerShell: set $env:NODE_OPTIONS first). The SQL below is
 * a simplified version of the templates in docs/database/schema-sql.md, not a copy of them.
 */
const DATABASE_URL = process.env['CATALOGUE_TEST_DATABASE_URL'];
const describeWithDatabase = DATABASE_URL ? describe : describe.skip;

const CONTRACT_PREFIX = 'zz-contract';
const CONTRACT_SET = `${CONTRACT_PREFIX}-set`;
// Set whose code (ZZRK) is the search term of the ranking tests: all of its cards match it.
const RANK_SET = `${CONTRACT_PREFIX}-rank`;
const RANK_TERM = 'zzrk';
const FILLER_COUNT = 25;
const SEEDED_COUNTS = [1, 3, 510, 1163];
const SEED_TIMEOUT_MS = 120_000;
// "catalogue_check", "collectionr_test", "test-db": the word on its own, not "latest" or "contest".
const DISPOSABLE_NAME = /(^|[^a-z])(test|check)([^a-z]|$)/i;

function assertDisposableDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!DISPOSABLE_NAME.test(name)) {
    throw new Error(
      `CATALOGUE_TEST_DATABASE_URL must point at a disposable database whose name contains "test" or "check" as a word (got "${name}")`,
    );
  }
}

describeWithDatabase('catalogue in a real PostgreSQL (opt-in)', () => {
  let prismaClient: PrismaClient;
  let repository: PrismaCardRepository;

  const notContract = { NOT: { tcgdexId: { startsWith: CONTRACT_PREFIX } } };

  async function counts(): Promise<number[]> {
    return [
      await prismaClient.licenceTCG.count(),
      await prismaClient.cardSet.count({ where: notContract }),
      await prismaClient.card.count({ where: notContract }),
      await prismaClient.variant.count({ where: { card: notContract } }),
    ];
  }

  async function allIds(): Promise<string> {
    const [cards, variants] = await Promise.all([
      prismaClient.card.findMany({
        where: notContract,
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
      prismaClient.variant.findMany({
        where: { card: notContract },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
    ]);
    return [...cards, ...variants].map((row) => row.id).join(',');
  }

  async function latestCardUpdate(): Promise<Date> {
    const rows = await prismaClient.$queryRaw<{ latest: Date }[]>`
      SELECT max("updatedAt") AS latest FROM cards WHERE "tcgdexId" NOT LIKE 'zz-contract%'`;
    return rows[0].latest;
  }

  // What the TCG microservice does: a raw UPSERT without id nor timestamps, French never erased.
  function rawUpsertCard(
    tcgdexId: string,
    nameEn: string,
    nameFr: string | null = null,
  ): Promise<number> {
    return prismaClient.$executeRaw`
      INSERT INTO cards ("setId", "tcgdexId", "number", "nameEn", "nameFr", "category")
      SELECT id, ${tcgdexId}, '1', ${nameEn}, ${nameFr}::text, 'Pokemon' FROM sets WHERE "tcgdexId" = ${CONTRACT_SET}
      ON CONFLICT ("tcgdexId") DO UPDATE SET
        "nameEn" = EXCLUDED."nameEn",
        "nameFr" = COALESCE(EXCLUDED."nameFr", cards."nameFr"),
        "updatedAt" = now()`;
  }

  function rawUpsertSet(tcgdexId: string, nameEn: string, nameFr: string | null): Promise<number> {
    return prismaClient.$executeRaw`
      INSERT INTO sets ("licenceTCGId", "tcgdexId", "nameEn", "nameFr", "officialCardCount", "totalCardCount")
      SELECT id, ${tcgdexId}, ${nameEn}, ${nameFr}::text, 1, 1 FROM licences_tcg WHERE slug = 'pokemon'
      ON CONFLICT ("tcgdexId") DO UPDATE SET
        "nameEn" = EXCLUDED."nameEn",
        "nameFr" = COALESCE(EXCLUDED."nameFr", sets."nameFr"),
        "updatedAt" = now()`;
  }

  function rawInsertVariant(
    cardTcgdexId: string,
    variantId: string,
    ignoreDuplicate = false,
  ): Promise<number> {
    return ignoreDuplicate
      ? prismaClient.$executeRaw`
          INSERT INTO variants ("cardId", "tcgdexVariantId", "type", "size")
          SELECT id, ${variantId}, 'holo', 'standard' FROM cards WHERE "tcgdexId" = ${cardTcgdexId}
          ON CONFLICT ("cardId", "tcgdexVariantId") DO NOTHING`
      : prismaClient.$executeRaw`
          INSERT INTO variants ("cardId", "tcgdexVariantId", "type", "size")
          SELECT id, ${variantId}, 'holo', 'standard' FROM cards WHERE "tcgdexId" = ${cardTcgdexId}`;
  }

  async function idOf(tcgdexId: string): Promise<string> {
    return (await prismaClient.card.findUniqueOrThrow({ where: { tcgdexId } })).id;
  }

  function insertCard(
    setTcgdexId: string,
    tcgdexId: string,
    number: string,
    nameEn: string,
    nameFr: string | null = null,
    rarity: string | null = null,
    category = 'Pokemon',
  ): Promise<number> {
    return prismaClient.$executeRaw`
      INSERT INTO cards ("setId", "tcgdexId", "number", "nameEn", "nameFr", "category", "rarity")
      SELECT id, ${tcgdexId}, ${number}, ${nameEn}, ${nameFr}::text, ${category}, ${rarity}::text
      FROM sets WHERE "tcgdexId" = ${setTcgdexId}
      ON CONFLICT ("tcgdexId") DO NOTHING`;
  }

  async function seedRankingFixtures(): Promise<void> {
    await prismaClient.$executeRaw`
      INSERT INTO sets ("licenceTCGId", "tcgdexId", "nameEn", "abbreviationOfficial", "officialCardCount", "totalCardCount")
      SELECT id, ${RANK_SET}, 'Rank set', 'ZZRK', 1, 1 FROM licences_tcg WHERE slug = 'pokemon'
      ON CONFLICT ("tcgdexId") DO NOTHING`;
    const rank = (suffix: string) => `${CONTRACT_PREFIX}-r-${suffix}`;
    // Inserted in reverse alphabetical order on purpose: the order must come from the query.
    await insertCard(RANK_SET, rank('twin-b'), '3', 'Zzrk Twin', null, 'Rare');
    await insertCard(RANK_SET, rank('twin-a'), '3', 'Zzrk Twin', null, 'Rare');
    await insertCard(RANK_SET, rank('pre-b'), '4', 'Zzrk Beta');
    await insertCard(RANK_SET, rank('pre-a'), '5', 'Zzrk Alpha');
    await insertCard(RANK_SET, rank('pre-fr'), '6', 'Yyy French prefix', 'Zzrk français');
    await insertCard(RANK_SET, rank('in'), '7', 'Big Zzrk');
    await insertCard(RANK_SET, rank('exact-en'), '1', 'Zzrk', null, 'Holo Rare VMAX', 'Trainer');
    await insertCard(RANK_SET, rank('exact-fr'), '2', 'Yyy French exact', 'ZZRK');
    await insertCard(RANK_SET, rank('num'), 'ZZRK', 'Zzz Number match');
    for (let index = FILLER_COUNT; index >= 1; index--) {
      const label = String(index).padStart(2, '0');
      await insertCard(RANK_SET, rank(`filler-${label}`), '9', `Aaa Filler ${label}`);
    }
    // The set 151 of the seed has the code MEW: its 207 cards all match "mew" through the set.
    await insertCard(CONTRACT_SET, `${CONTRACT_PREFIX}-mew`, '1', 'Mew', 'Mew', 'Rare');
    await seedNumberFixtures();
    await seedLanguageFixtures();
  }

  // Printed numbers around 6 / 06 / 006, and a name shared by all of them (znn) to combine q and number.
  async function seedNumberFixtures(): Promise<void> {
    const num = (suffix: string) => `${CONTRACT_PREFIX}-n-${suffix}`;
    await insertCard(CONTRACT_SET, num('seven'), '7', 'Znn Zeta');
    await insertCard(CONTRACT_SET, num('long'), '0006', 'Znn Eps');
    await insertCard(CONTRACT_SET, num('tg'), 'TG06', 'Znn Delta');
    await insertCard(CONTRACT_SET, num('xtg'), 'XTG06', 'Znn Aaa');
    await insertCard(CONTRACT_SET, num('zsix'), '06', 'Znn Gamma');
    await insertCard(CONTRACT_SET, num('six'), '6', 'Znn Beta');
    await insertCard(CONTRACT_SET, num('alpha'), '16', 'Znn Alpha');
    await insertCard(CONTRACT_SET, num('big'), '6', 'Big Znn');
  }

  // Names whose alphabetical order is not the same in English and in French, a missing French name
  // (NULL), an empty one, and two cards with the same names (only the TCGdex id tells them apart).
  async function seedLanguageFixtures(): Promise<void> {
    const lang = (suffix: string) => `${CONTRACT_PREFIX}-l-${suffix}`;
    await insertCard(CONTRACT_SET, lang('in'), '1', 'Big Zzl', 'Grand Zzl');
    await insertCard(CONTRACT_SET, lang('twin-b'), '1', 'Zzl Twin', 'Zzl Jumeau');
    await insertCard(CONTRACT_SET, lang('twin-a'), '1', 'Zzl Twin', 'Zzl Jumeau');
    await insertCard(CONTRACT_SET, lang('zebra'), '1', 'Zzl Zebra', null);
    await insertCard(CONTRACT_SET, lang('banana'), '1', 'Zzl Banana', '');
    await insertCard(CONTRACT_SET, lang('mango'), '1', 'Zzl Mango', 'Zzl Abricot');
    await insertCard(CONTRACT_SET, lang('apple'), '1', 'Zzl Apple', 'Zzl Zèbre');
    await insertCard(CONTRACT_SET, lang('frp'), '1', 'Qqq Fr only', 'Zzl Fr only');
    await insertCard(CONTRACT_SET, lang('exact'), '1', 'Zzl', 'Zzl');
  }

  beforeAll(async () => {
    if (!DATABASE_URL) {
      throw new Error('CATALOGUE_TEST_DATABASE_URL is not set');
    }
    assertDisposableDatabase(DATABASE_URL);
    prismaClient = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
    repository = new PrismaCardRepository(prismaClient);

    const existing = await counts().catch((error: unknown) => {
      const reason = error instanceof Error ? error.message.split('\n').pop() : String(error);
      throw new Error(
        `Cannot read the catalogue tables (${reason}): check the URL, and run prisma migrate deploy on this database first`,
      );
    });
    const isEmpty = existing.every((count) => count === 0);
    const isSeeded = existing.join() === SEEDED_COUNTS.join();
    if (!isEmpty && !isSeeded) {
      throw new Error(
        `This database already holds a catalogue that is not the seeded one (${existing.join('/')}): use an empty one`,
      );
    }

    await seedCatalogue(prismaClient);

    // A set of their own for the rows these tests write, so the reference sets are never touched.
    await prismaClient.$executeRaw`
      INSERT INTO sets ("licenceTCGId", "tcgdexId", "nameEn", "officialCardCount", "totalCardCount")
      SELECT id, ${CONTRACT_SET}, 'Contract set', 1, 1 FROM licences_tcg WHERE slug = 'pokemon'
      ON CONFLICT ("tcgdexId") DO NOTHING`;
    await rawUpsertCard(`${CONTRACT_PREFIX}-1`, 'First name');
    await rawUpsertCard(`${CONTRACT_PREFIX}-2`, 'Other card');
    await rawUpsertCard(`${CONTRACT_PREFIX}-pct`, 'Zz 100% Real');
    await rawUpsertCard(`${CONTRACT_PREFIX}-pcx`, 'Zz 100X Real');
    await rawUpsertCard(`${CONTRACT_PREFIX}-us`, 'Zz_Under');
    await rawUpsertCard(`${CONTRACT_PREFIX}-ux`, 'ZzXUnder');
    await rawUpsertCard(`${CONTRACT_PREFIX}-bs`, 'Zz back\\slash');
    await seedRankingFixtures();
  }, SEED_TIMEOUT_MS);

  afterAll(async () => {
    if (!prismaClient) {
      return;
    }
    await prismaClient.$executeRaw`
      DELETE FROM variants WHERE "cardId" IN (SELECT id FROM cards WHERE "tcgdexId" LIKE 'zz-contract%')`;
    await prismaClient.$executeRaw`DELETE FROM cards WHERE "tcgdexId" LIKE 'zz-contract%'`;
    await prismaClient.$executeRaw`DELETE FROM sets WHERE "tcgdexId" LIKE 'zz-contract%'`;
    await prismaClient.$disconnect();
  });

  describe('seed', () => {
    it('inserts the licence, the three sets, their cards and their printings', async () => {
      await expect(counts()).resolves.toEqual(SEEDED_COUNTS);
    });

    it(
      'is idempotent: seeding again changes neither the counts, nor an id, nor a date',
      async () => {
        const idsBefore = await allIds();
        const updateBefore = await latestCardUpdate();

        await seedCatalogue(prismaClient);

        await expect(counts()).resolves.toEqual(SEEDED_COUNTS);
        expect(await allIds()).toBe(idsBefore);
        expect(await latestCardUpdate()).toEqual(updateBefore);
      },
      SEED_TIMEOUT_MS,
    );

    it(
      'never overwrites a row the microservice has refreshed',
      async () => {
        try {
          await prismaClient.$executeRaw`UPDATE cards SET "nameEn" = 'Refreshed by TCG' WHERE "tcgdexId" = 'swsh3-20'`;

          await seedCatalogue(prismaClient);

          const card = await prismaClient.card.findUniqueOrThrow({
            where: { tcgdexId: 'swsh3-20' },
          });
          expect(card.nameEn).toBe('Refreshed by TCG');
        } finally {
          await prismaClient.$executeRaw`UPDATE cards SET "nameEn" = 'Charizard VMAX' WHERE "tcgdexId" = 'swsh3-20'`;
        }
      },
      SEED_TIMEOUT_MS,
    );
  });

  describe('upsert contract of the TCG microservice', () => {
    it('inserts a card without id, timestamps nor lists, then updates it in place', async () => {
      await rawUpsertCard(`${CONTRACT_PREFIX}-upsert`, 'First name');
      await rawUpsertCard(`${CONTRACT_PREFIX}-upsert`, 'Second name');

      const rows = await prismaClient.card.findMany({
        where: { tcgdexId: `${CONTRACT_PREFIX}-upsert` },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ nameEn: 'Second name', types: [], dexIds: [] });
      expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('never erases a French name when a later call only has the English one', async () => {
      await rawUpsertCard(`${CONTRACT_PREFIX}-fr`, 'Zz Alpha', 'Zz Alpha fr');
      await rawUpsertCard(`${CONTRACT_PREFIX}-fr`, 'Zz Alpha renamed', null);

      const card = await prismaClient.card.findUniqueOrThrow({
        where: { tcgdexId: `${CONTRACT_PREFIX}-fr` },
      });
      expect(card).toMatchObject({ nameEn: 'Zz Alpha renamed', nameFr: 'Zz Alpha fr' });
    });

    it('does the same for a set', async () => {
      await rawUpsertSet(`${CONTRACT_PREFIX}-set-fr`, 'Set', 'Ensemble');
      await rawUpsertSet(`${CONTRACT_PREFIX}-set-fr`, 'Set renamed', null);

      const set = await prismaClient.cardSet.findUniqueOrThrow({
        where: { tcgdexId: `${CONTRACT_PREFIX}-set-fr` },
      });
      expect(set).toMatchObject({ nameEn: 'Set renamed', nameFr: 'Ensemble' });
    });

    it('refuses a NULL list: the application never has to guess what it means', async () => {
      await expect(
        prismaClient.$executeRaw`
          INSERT INTO cards ("setId", "tcgdexId", "number", "nameEn", "category", "types")
          SELECT id, ${CONTRACT_PREFIX + '-null'}, '1', 'X', 'Pokemon', NULL FROM sets WHERE "tcgdexId" = ${CONTRACT_SET}`,
      ).rejects.toThrow(/null value|not-null/i);
    });

    it('writes nothing, and says nothing, when the parent of an INSERT ... SELECT is missing', async () => {
      await expect(rawInsertVariant(`${CONTRACT_PREFIX}-no-such-card`, 'v')).resolves.toBe(0);
    });

    it('identifies a printing by its card and its variant id: shared between cards, unique inside one', async () => {
      await rawInsertVariant(`${CONTRACT_PREFIX}-1`, 'shared-variant', true);
      await rawInsertVariant(`${CONTRACT_PREFIX}-2`, 'shared-variant', true);

      await expect(rawInsertVariant(`${CONTRACT_PREFIX}-1`, 'shared-variant')).rejects.toThrow(
        /unique|duplicate/i,
      );
    });

    it('refuses to delete a licence, a set or a card that still has children', async () => {
      await expect(
        prismaClient.$executeRaw`DELETE FROM licences_tcg WHERE slug = 'pokemon'`,
      ).rejects.toThrow(/foreign key/i);
      await expect(
        prismaClient.$executeRaw`DELETE FROM sets WHERE "tcgdexId" = 'swsh3'`,
      ).rejects.toThrow(/foreign key/i);
      await expect(
        prismaClient.$executeRaw`DELETE FROM cards WHERE "tcgdexId" = 'base1-4'`,
      ).rejects.toThrow(/foreign key/i);
    });
  });

  describe('repository', () => {
    it('reads a whole set in printed order, with the numbers as text', async () => {
      const swsh3 = await prismaClient.cardSet.findUniqueOrThrow({ where: { tcgdexId: 'swsh3' } });
      const sv35 = await prismaClient.cardSet.findUniqueOrThrow({ where: { tcgdexId: 'sv03.5' } });

      const cards = await repository.findBySetId(swsh3.id);
      const recent = await repository.findBySetId(sv35.id);

      expect(cards).toHaveLength(201);
      expect(cards.slice(0, 10).map((card) => card.number)).toEqual([
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8',
        '9',
        '10',
      ]);
      expect(
        cards.every((card, i) => i === 0 || Card.compareByNumber(cards[i - 1], card) <= 0),
      ).toBe(true);
      expect(recent[0].number).toBe('001');
      expect(recent[5].number).toBe('006');
    });

    it('reads a card with its set, its series, its licence and its printings', async () => {
      const card = await repository.findById(await idOf('base1-4'));

      expect(card?.nameIn('fr')).toBe('Dracaufeu');
      expect(card?.set.name.in('fr')).toBe('Set de Base');
      expect(card?.set.licenceTCG.slug).toBe('pokemon');
      expect(card?.variants).toHaveLength(4);
    });

    it('reads the printings of a card in a stable order: type, then TCGdex variant id', async () => {
      const card = await repository.findById(await idOf('base1-4'));

      expect(card?.variants.map((variant) => variant.tcgdexVariantId)).toEqual([
        '3takscxpcqoqcfnxk1ivs2y6',
        '4ffrmhcfiaejakhepqdkx7o',
        'mtltux8qtgdu4exu903oasum21juxbvx6lx',
        'zqq5g2u9n0st0gren5bssktmac2ywqaw',
      ]);
    });
    it('falls back on English for a card that has no French name', async () => {
      const card = await repository.findById(await idOf(`${CONTRACT_PREFIX}-1`));

      expect(card?.name.fr).toBeNull();
      expect(card?.nameIn('fr')).toBe('First name');
    });

    it('still reads a series and a previous evolution known in French only', async () => {
      await prismaClient.$executeRaw`
        UPDATE sets SET "serieTcgdexId" = 'zz', "serieNameFr" = 'Serie en francais' WHERE "tcgdexId" = ${CONTRACT_SET}`;
      await prismaClient.$executeRaw`
        UPDATE cards SET "evolveFromFr" = 'Reptincel' WHERE "tcgdexId" = ${CONTRACT_PREFIX + '-2'}`;

      const card = await repository.findById(await idOf(`${CONTRACT_PREFIX}-2`));

      expect(card?.set.serie?.name.in('en')).toBe('Serie en francais');
      expect(card?.evolveFrom?.in('fr')).toBe('Reptincel');
    });

    it('does not fail on an id that is not a UUID', async () => {
      await expect(repository.findById('not-a-uuid')).resolves.toBeNull();
      await expect(repository.findBySetId('swsh3')).resolves.toEqual([]);
    });

    it('finds cards by their French or English name, ignoring case', async () => {
      const french = await repository.searchByName(CardNameSearch.create({ term: 'DRACAU' }));
      const english = await repository.searchByName(
        CardNameSearch.create({ term: 'charizard ex' }),
      );

      expect(french.length).toBeGreaterThan(0);
      expect(french.every((card) => (card.name.fr ?? '').toLowerCase().includes('dracau'))).toBe(
        true,
      );
      expect(english.length).toBeGreaterThan(0);
      expect(
        english.every((card) => card.nameIn('en').toLowerCase().includes('charizard ex')),
      ).toBe(true);
    });

    it('returns each card with the set it belongs to', async () => {
      const cards = await repository.searchByName(CardNameSearch.create({ term: 'charizard' }));

      expect(new Set(cards.map((card) => card.set.name.en))).toEqual(
        new Set(['Base Set', 'Darkness Ablaze', '151']),
      );
    });

    describe('a % _ or \\ typed by the user is text, not a LIKE pattern', () => {
      const search = (term: string) => repository.searchByName(CardNameSearch.create({ term }));
      const tcgdexIds = (cards: readonly Card[]) => cards.map((card) => card.tcgdexId);

      it('matches nothing when the character is a wildcard in disguise', async () => {
        for (const term of ['%%', '__', 'p%', 'a_b']) {
          await expect(search(term)).resolves.toEqual([]);
        }
      });

      it('finds the card that really contains the character, and only that one', async () => {
        expect(tcgdexIds(await search('Zz 100%'))).toEqual([`${CONTRACT_PREFIX}-pct`]);
        expect(tcgdexIds(await search('Zz_Under'))).toEqual([`${CONTRACT_PREFIX}-us`]);
        expect(tcgdexIds(await search('Zz back\\slash'))).toEqual([`${CONTRACT_PREFIX}-bs`]);
      });
    });

    it("treats an apostrophe as a character (Farfetch'd) and applies the limit", async () => {
      const apostrophe = await repository.searchByName(
        CardNameSearch.create({ term: "farfetch'd" }),
      );
      const limited = await repository.searchByName(
        CardNameSearch.create({ term: 'ex', limit: 3 }),
      );

      expect(apostrophe.length).toBeGreaterThan(0);
      expect(limited).toHaveLength(3);
    });
  });

  describe('search (general term, filters, ranking)', () => {
    const search = (props: CardCatalogueSearchProps): Promise<readonly CardSearchResult[]> =>
      repository.search(CardCatalogueSearch.create(props));
    const ids = (cards: readonly CardSearchResult[]): string[] =>
      cards.map((card) => card.tcgdexId);
    const rank = (suffix: string) => `${CONTRACT_PREFIX}-r-${suffix}`;
    const fillers = Array.from(
      { length: FILLER_COUNT },
      (_, index) => `${CONTRACT_PREFIX}-r-filler-${String(index + 1).padStart(2, '0')}`,
    );
    // 6, 06 and 006 are the same number (1 to 3 ASCII digits); any other number is compared as text.
    const sameNumber = (number: string, term: string): boolean => {
      const bare = (value: string) => (/^[0-9]{1,3}$/.test(value) ? String(Number(value)) : value);
      return /^[0-9]{1,3}$/.test(term) && /^[0-9]{1,3}$/.test(number)
        ? bare(number) === bare(term)
        : number.toLowerCase() === term.toLowerCase();
    };
    // Independent of the SQL: the level of a card for a term, from the five rules of the contract.
    const levelOf = (card: CardSearchResult, term: string): number => {
      const lower = term.toLowerCase();
      const names = [card.nameEn, card.nameFr ?? ''].map((name) => name.toLowerCase());
      if (sameNumber(card.number, term)) return 1;
      if (names.includes(lower)) return 2;
      if (names.some((name) => name.startsWith(lower))) return 3;
      if (names.some((name) => name.includes(lower))) return 4;
      return 5;
    };

    it('puts the five levels in order, then English name, then TCGdex id', async () => {
      const cards = await search({ query: RANK_TERM, limit: 50 });

      expect(ids(cards)).toEqual([
        rank('num'), // 1. number equal to the term (ZZRK, whatever the case)
        rank('exact-fr'), // 2. name equal to the term, French (ZZRK) before English: 'Yyy' < 'Zzrk'
        rank('exact-en'),
        rank('pre-fr'), // 3. name starting with the term, French included
        rank('pre-a'),
        rank('pre-b'),
        rank('twin-a'), // same name: the TCGdex id decides, whatever the insertion order
        rank('twin-b'),
        rank('in'), // 4. name containing the term
        ...fillers, // 5. set code only
      ]);
    });

    it('ranks BEFORE the limit: a name match is not pushed out by 25 set-code matches', async () => {
      const cards = await search({ query: RANK_TERM, limit: 10 });

      expect(ids(cards)).toEqual([
        rank('num'),
        rank('exact-fr'),
        rank('exact-en'),
        rank('pre-fr'),
        rank('pre-a'),
        rank('pre-b'),
        rank('twin-a'),
        rank('twin-b'),
        rank('in'),
        fillers[0],
      ]);
    });

    it('finds an exact Mew before the 207 cards of the set whose code is MEW (limit 20)', async () => {
      for (const term of ['mew', 'MEW', 'Mew']) {
        const cards = await search({ query: term, limit: 20 });

        expect(cards).toHaveLength(20);
        expect(cards[0].tcgdexId).toBe(`${CONTRACT_PREFIX}-mew`);
        const levels = cards.map((card) => levelOf(card, 'mew'));
        expect(levels.filter((level) => level <= 4).length).toBeGreaterThanOrEqual(7);
        expect(levels).toEqual([...levels].sort((a, b) => a - b));
        // The cards of the set 151 that are only there for their code come last.
        expect(levels.lastIndexOf(3)).toBeLessThan(levels.indexOf(5));
      }
    });

    it.each(['mew', 'MEW', 'pikachu', 'chariz', 'DRACAUFEU', 'dracau', '4', '006', '151', 'ex'])(
      'never ranks a lower level before a higher one (%s)',
      async (term) => {
        const cards = await search({ query: term, limit: 50 });
        const levels = cards.map((card) => levelOf(card, term));

        expect(cards.length).toBeGreaterThan(0);
        expect(levels).toEqual([...levels].sort((a, b) => a - b));
      },
    );

    it('ranks the exact French name first, and the exact English name first', async () => {
      const french = await search({ query: 'dracaufeu', language: 'fr', limit: 50 });
      const english = await search({ query: 'pikachu', limit: 50 });

      expect(french[0].nameFr?.toLowerCase()).toBe('dracaufeu');
      expect(english[0].nameEn.toLowerCase()).toBe('pikachu');
    });

    it('accepts one digit as q: the cards numbered 4 (or 04, 004) come first, whatever their name', async () => {
      const cards = await search({ query: '4', limit: 50 });
      const exact = await prismaClient.card.count({
        where: { number: { in: ['4', '04', '004'] } },
      });

      expect(exact).toBeGreaterThan(1);
      expect(cards.slice(0, exact).every((card) => ['4', '04', '004'].includes(card.number))).toBe(
        true,
      );
      expect(['4', '04', '004']).not.toContain(cards[exact].number);
    });

    it('still filters by number, by name and by set, and ranking never bypasses a filter', async () => {
      const number = await search({ number: '006' });
      const named = await search({ query: RANK_TERM, name: 'Beta' });
      const scoped = await search({ query: 'mew', set: 'Darkness', limit: 50 });
      const restricted = await search({ query: RANK_TERM, number: '3' });

      expect(number.length).toBeGreaterThan(0);
      expect(
        number.every((card) => card.number.includes('006') || ['6', '06'].includes(card.number)),
      ).toBe(true);
      expect(ids(named)).toEqual([rank('pre-b')]);
      expect(scoped.map((card) => card.nameEn)).toEqual(['Mew V']);
      expect(ids(restricted)).toEqual([rank('twin-a'), rank('twin-b')]);
    });

    it('keeps the order of the English name and TCGdex id when there is no general term', async () => {
      const cards = await search({ set: 'Rank', limit: 50 });

      expect(ids(cards).slice(0, 3)).toEqual(fillers.slice(0, 3));
      expect(cards).toHaveLength(FILLER_COUNT + 9);
    });

    describe('printed numbers: exact before partial, 6 = 06 = 006', () => {
      const EQUIVALENT = ['6', '06', '006'];
      const num = (suffix: string) => `${CONTRACT_PREFIX}-n-${suffix}`;
      const alphabetical = (where: object) =>
        prismaClient.card.findMany({
          where,
          orderBy: [{ nameEn: 'asc' }, { tcgdexId: 'asc' }],
          select: { tcgdexId: true, number: true },
        });

      it('finds base1-6 with number=6 and the default limit, although it is far after the 20th alphabetically', async () => {
        const byName = await alphabetical({ number: { contains: '6' } });
        const equivalent = new Set(
          (await alphabetical({ number: { in: EQUIVALENT } })).map((card) => card.tcgdexId),
        );
        const cards = await search({ number: '6', limit: 20 });

        // The defect: with only the alphabetical order, base1-6 is past the limit.
        expect(byName.findIndex((card) => card.tcgdexId === 'base1-6')).toBeGreaterThanOrEqual(20);
        expect(cards).toHaveLength(20);
        expect(ids(cards)).toContain('base1-6');
        // The exact (equivalent) numbers first, then the partial ones, each in the alphabetical order.
        expect(ids(cards).slice(0, equivalent.size)).toEqual(
          byName.filter((card) => equivalent.has(card.tcgdexId)).map((card) => card.tcgdexId),
        );
        expect(ids(cards).slice(equivalent.size)).toEqual(
          byName
            .filter((card) => !equivalent.has(card.tcgdexId))
            .slice(0, 20 - equivalent.size)
            .map((card) => card.tcgdexId),
        );
      });

      it.each([
        ['number', '6'],
        ['number', '06'],
        ['number', '006'],
        ['query', '6'],
        ['query', '06'],
        ['query', '006'],
      ] as const)('puts the same exact numbers first with %s=%s', async (parameter, value) => {
        const cards = await search({ [parameter]: value, limit: 50 });
        const equivalent = await alphabetical({ number: { in: EQUIVALENT } });

        expect(ids(cards).slice(0, equivalent.length)).toEqual(
          equivalent.map((card) => card.tcgdexId),
        );
        expect(EQUIVALENT).toContain(cards[0].number);
      });

      it('returns the number as it is stored: 6, 06 and 006 are not rewritten', async () => {
        const cards = await search({ number: '6', limit: 50 });

        expect(
          cards.filter((card) => EQUIVALENT.includes(card.number)).map((c) => c.number),
        ).toEqual(expect.arrayContaining(['6', '06', '006']));
      });

      it('keeps the partial matches after the exact ones (06 also finds 106 and 206)', async () => {
        const cards = await search({ number: '06', limit: 50 });
        const firstPartial = cards.findIndex((card) => !EQUIVALENT.includes(card.number));

        expect(firstPartial).toBeGreaterThan(0);
        expect(cards.slice(firstPartial).every((card) => card.number.includes('06'))).toBe(true);
        expect(cards.slice(firstPartial).some((card) => card.number === '106')).toBe(true);
        expect(cards.slice(0, firstPartial).every((card) => EQUIVALENT.includes(card.number))).toBe(
          true,
        );
      });

      it('does not apply the equivalence to other numbers: TG06 stays text, 0006 has four digits', async () => {
        const tg = await search({ number: 'tg06' });
        const long = await search({ number: '0006' });

        // exact (any case) before the card that only contains it
        expect(ids(tg)).toEqual([num('tg'), num('xtg')]);
        expect(ids(long)).toEqual([num('long')]);
        expect(ids(await search({ number: 'TG6' }))).toEqual([]);
      });

      it('keeps the five levels of q first, then the number as a tie-break inside a level', async () => {
        const cards = await search({ query: 'znn', number: '6', limit: 50 });

        expect(ids(cards)).toEqual([
          num('six'), // level 3 (name starts with znn), number 6: exact
          num('zsix'), // level 3, number 06: exact (equivalent)
          num('xtg'), // level 3, partial numbers, alphabetical order
          num('alpha'),
          num('tg'),
          num('long'),
          num('big'), // level 4 (name contains znn) stays last although its number 6 is exact
        ]);
        expect(ids(cards)).not.toContain(num('seven')); // the number filter still restricts
      });
    });

    describe('alphabetical order follows the selected language', () => {
      const lang = (suffix: string) => `${CONTRACT_PREFIX}-l-${suffix}`;
      const names = (cards: readonly CardSearchResult[]) => ids(cards);

      it('sorts a name filter on the English name by default and for en', async () => {
        const expected = [
          lang('in'), // Big Zzl
          lang('frp'), // Qqq Fr only
          lang('exact'), // Zzl
          lang('apple'),
          lang('banana'),
          lang('mango'),
          lang('twin-a'), // same names: the TCGdex id decides
          lang('twin-b'),
          lang('zebra'),
        ];

        expect(names(await search({ name: 'zzl', limit: 50 }))).toEqual(expected);
        expect(names(await search({ name: 'zzl', language: 'en', limit: 50 }))).toEqual(expected);
      });

      it('sorts a name filter on the French name shown, English when it is NULL, an empty name first', async () => {
        const cards = await search({ name: 'zzl', language: 'fr', limit: 50 });

        expect(names(cards)).toEqual([
          lang('banana'), // '' : an empty French name is a name (LocalizedText), it sorts first
          lang('in'), // Grand Zzl
          lang('exact'), // Zzl
          lang('mango'), // Zzl Abricot
          lang('frp'), // Zzl Fr only
          lang('twin-a'), // Zzl Jumeau, same name: the TCGdex id decides
          lang('twin-b'),
          lang('zebra'), // NULL: falls back on Zzl Zebra
          lang('apple'), // Zzl Zèbre: after Zzl Zebra (accent is a tie-break, not a letter)
        ]);
      });

      it('keeps the five levels of q for both languages and sorts inside each level', async () => {
        const english = await search({ query: 'zzl', language: 'en', limit: 50 });
        const french = await search({ query: 'zzl', language: 'fr', limit: 50 });

        expect(names(english)).toEqual([
          lang('exact'), // 2: name equal to the term
          lang('frp'), // 3: name starts with the term, English order
          lang('apple'),
          lang('banana'),
          lang('mango'),
          lang('twin-a'),
          lang('twin-b'),
          lang('zebra'),
          lang('in'), // 4: name contains the term
        ]);
        expect(names(french)).toEqual([
          lang('exact'),
          lang('banana'), // 3, French order
          lang('mango'),
          lang('frp'),
          lang('twin-a'),
          lang('twin-b'),
          lang('zebra'),
          lang('apple'),
          lang('in'), // 4 stays last although Grand Zzl would come first alphabetically
        ]);
      });

      it('keeps the name and the order consistent: the sorted names are the displayed ones', async () => {
        const cards = await search({ name: 'zzl', language: 'fr', limit: 50 });
        const shown = cards.map((card) => card.nameFr ?? card.nameEn);

        expect(shown).toEqual([...shown].sort((a, b) => a.localeCompare(b, 'en')));
      });

      it('applies the language to the number filter, and the limit comes after the order', async () => {
        const french = await search({ number: '1', name: 'zzl', language: 'fr', limit: 2 });

        expect(names(french)).toEqual([lang('banana'), lang('in')]);
      });

      it('gives the same page twice, whatever the language', async () => {
        for (const language of ['en', 'fr'] as const) {
          const first = await search({ query: 'zzl', language, limit: 50 });
          const second = await search({ query: 'zzl', language, limit: 50 });

          expect(names(second)).toEqual(names(first));
        }
      });
    });

    it('gives the same page twice', async () => {
      const first = await search({ query: 'ex', limit: 50 });
      const second = await search({ query: 'ex', limit: 50 });

      expect(ids(second)).toEqual(ids(first));
    });

    it('returns the real rarity and category of the card, null when it has none', async () => {
      const [exact] = await search({ query: rank('exact-en') });
      const [seeded] = await search({ query: 'sv03.5-151' });
      const stored = await prismaClient.card.findUniqueOrThrow({
        where: { tcgdexId: seeded.tcgdexId },
      });
      const [withoutRarity] = await search({ query: 'Zzrk Beta' });

      expect(exact).toMatchObject({ rarity: 'Holo Rare VMAX', category: 'Trainer' });
      expect(seeded).toMatchObject({ rarity: stored.rarity, category: stored.category });
      expect(seeded.rarity).not.toBeNull();
      expect(withoutRarity).toMatchObject({ rarity: null, category: 'Pokemon' });
    });

    it('returns the card id that the collection endpoint expects, with its set', async () => {
      const [card] = await search({ query: 'sv03.5-151' });

      expect(card.id).toBe(await idOf('sv03.5-151'));
      expect(card.set).toMatchObject({ tcgdexId: 'sv03.5', abbreviationOfficial: 'MEW' });
    });

    it('gives an empty list when nothing matches', async () => {
      await expect(search({ query: 'zzzzqqqq' })).resolves.toEqual([]);
      await expect(search({ query: '9999999' })).resolves.toEqual([]);
    });

    it('searches % _ and \\ as text, and keeps SQL in a term inert', async () => {
      const before = await prismaClient.card.count();

      for (const term of ['%%', '__', '%_', 'p%', 'a_b', '\\\\', "'; DROP TABLE cards; --"]) {
        await expect(search({ query: term })).resolves.toEqual([]);
      }
      expect(ids(await search({ query: 'Zz 100%' }))).toEqual([`${CONTRACT_PREFIX}-pct`]);
      expect(ids(await search({ query: 'Zz_Under' }))).toEqual([`${CONTRACT_PREFIX}-us`]);
      expect(ids(await search({ query: 'Zz back\\slash' }))).toEqual([`${CONTRACT_PREFIX}-bs`]);
      await expect(prismaClient.card.count()).resolves.toBe(before);
    });
  });
});
