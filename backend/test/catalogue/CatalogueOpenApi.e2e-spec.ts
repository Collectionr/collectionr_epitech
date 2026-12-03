// This test uses createAuthTestApp's infrastructure doubles. It validates HTTP and OpenAPI
// behavior only; the SQL (ranking, filters, rarity/category) is covered on a real PostgreSQL by the
// opt-in suite prisma/catalogue/CatalogueDatabase.spec.ts.
process.env.THROTTLE_LIMIT = '100000';

import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { OpenAPIObject } from '@nestjs/swagger';
import { createAuthTestApp } from '../auth/AuthTestDoubles';
import type { AuthTestContext } from '../auth/AuthTestDoubles';
import { CARD_REPOSITORY } from '../../src/modules/catalogue/application/ports/ICardRepository';
import type { ICardRepository } from '../../src/modules/catalogue/application/ports/ICardRepository';
import type { CardSearchResult } from '../../src/modules/catalogue/domain/entities/CardSearchResult';
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  MAX_SEARCH_TERM_LENGTH,
  MIN_SEARCH_TERM_LENGTH,
} from '../../src/modules/catalogue/domain/value-objects/CardNameSearch';
import { MIN_NUMBER_TERM_LENGTH } from '../../src/modules/catalogue/domain/value-objects/CardCatalogueSearch';
import type { CardSearchResponseDto } from '../../src/modules/catalogue/application/dtos/CatalogueSearchDtos';

const RESULT: CardSearchResult = {
  id: 'c36fbf34-c84d-4464-a0a4-aa1839ad1add',
  tcgdexId: 'swsh3-20',
  number: '20',
  nameEn: 'Charizard VMAX',
  nameFr: 'Dracaufeu VMAX',
  category: 'Pokemon',
  rarity: 'Holo Rare VMAX',
  imageUrlEn: 'https://assets.tcgdex.net/en/swsh/swsh3/20',
  imageUrlFr: 'https://assets.tcgdex.net/fr/swsh/swsh3/20',
  set: {
    id: '1de9327c-6851-4e26-b347-322d465e34f7',
    tcgdexId: 'swsh3',
    nameEn: 'Darkness Ablaze',
    nameFr: 'Ténèbres Embrasées',
    abbreviationOfficial: 'DAA',
    abbreviationFr: 'TEM',
  },
};

describe('Catalogue search (e2e and OpenAPI)', () => {
  let context: AuthTestContext;
  let document: OpenAPIObject;
  let search: jest.Mock;

  beforeAll(async () => {
    search = jest.fn().mockResolvedValue([RESULT]);
    const repository: ICardRepository = {
      findById: jest.fn(),
      findBySetId: jest.fn(),
      searchByName: jest.fn(),
      search,
    };
    context = await createAuthTestApp({
      overrides: [{ token: CARD_REPOSITORY, value: repository }],
    });
    document = SwaggerModule.createDocument(context.app, new DocumentBuilder().build());
  });

  afterAll(async () => {
    await context.app.close();
  });

  it('documents the public route with all catalogue parameters', () => {
    const operation = document.paths['/api/v1/cards/search']?.get;

    expect(operation).toBeDefined();
    expect(operation?.tags).toContain('Cartes');
    expect(operation?.security ?? []).toEqual([]);
    expect(
      operation?.parameters?.map((parameter) => ('name' in parameter ? parameter.name : '')),
    ).toEqual(expect.arrayContaining(['q', 'query', 'name', 'set', 'number', 'language', 'limit']));
  });

  it('returns a limited catalogue result without authentication', async () => {
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/cards/search?q=chariz&limit=10&language=fr',
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<readonly CardSearchResponseDto[]>();
    expect(body).toHaveLength(1);
    expect(body[0].tcgdexId).toBe('swsh3-20');
    expect(body[0].number).toBe('20');
    expect(body[0].name).toBe('Dracaufeu VMAX');
    expect(body[0].set.tcgdexId).toBe('swsh3');
  });

  it('returns rarity and category next to every previous field', async () => {
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/cards/search?q=chariz',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        id: RESULT.id,
        tcgdexId: 'swsh3-20',
        number: '20',
        name: 'Charizard VMAX',
        nameEn: 'Charizard VMAX',
        nameFr: 'Dracaufeu VMAX',
        category: 'Pokemon',
        rarity: 'Holo Rare VMAX',
        set: RESULT.set,
        imageUrlEn: RESULT.imageUrlEn,
        imageUrlFr: RESULT.imageUrlFr,
      },
    ]);
  });

  it('returns a null rarity when the card has none', async () => {
    search.mockResolvedValueOnce([{ ...RESULT, rarity: null }]);

    const response = await context.app.inject({ method: 'GET', url: '/api/v1/cards/search?q=ch' });

    expect(response.json<CardSearchResponseDto[]>()[0].rarity).toBeNull();
  });

  it.each(['q', 'query'])('accepts a single digit in %s and keeps it as text', async (param) => {
    search.mockClear();

    const response = await context.app.inject({
      method: 'GET',
      url: `/api/v1/cards/search?${param}=4`,
    });

    expect(response.statusCode).toBe(200);
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: '4' }));
  });

  it('keeps the leading zeros of q and of the number filter', async () => {
    search.mockClear();

    await context.app.inject({ method: 'GET', url: '/api/v1/cards/search?q=006' });
    await context.app.inject({ method: 'GET', url: '/api/v1/cards/search?number=006' });

    expect(search).toHaveBeenNthCalledWith(1, expect.objectContaining({ query: '006' }));
    expect(search).toHaveBeenNthCalledWith(2, expect.objectContaining({ number: '006' }));
  });

  it.each(['q=a', 'q=M', 'q=', 'q=%20%20', 'q=!', 'query=a', 'query=', 'query=%20'])(
    'refuses a general term that is empty or a single character that is not a digit (%s)',
    async (queryString) => {
      search.mockClear();

      const response = await context.app.inject({
        method: 'GET',
        url: `/api/v1/cards/search?${queryString}`,
      });

      expect(response.statusCode).toBe(400);
      expect(search).not.toHaveBeenCalled();
    },
  );

  it('documents the limits the validation really applies', async () => {
    const operation = document.paths['/api/v1/cards/search']?.get;
    const schemaOf = (name: string) =>
      (operation?.parameters ?? []).flatMap((parameter) =>
        'name' in parameter && parameter.name === name ? [parameter.schema] : [],
      )[0];

    for (const name of ['q', 'query', 'name', 'set', 'number']) {
      expect(schemaOf(name)).toMatchObject({ maxLength: MAX_SEARCH_TERM_LENGTH });
    }
    expect(schemaOf('name')).toMatchObject({ minLength: MIN_SEARCH_TERM_LENGTH });
    expect(schemaOf('set')).toMatchObject({ minLength: MIN_SEARCH_TERM_LENGTH });
    // A number (and a single-digit general term) can be one character long.
    expect(schemaOf('number')).toMatchObject({ minLength: MIN_NUMBER_TERM_LENGTH });
    expect(schemaOf('q')).toMatchObject({ minLength: MIN_NUMBER_TERM_LENGTH });
    expect(schemaOf('limit')).toMatchObject({
      minimum: 1,
      maximum: MAX_SEARCH_LIMIT,
      default: DEFAULT_SEARCH_LIMIT,
    });

    const atLimit = await context.app.inject({
      method: 'GET',
      url: `/api/v1/cards/search?q=${'a'.repeat(MAX_SEARCH_TERM_LENGTH)}&limit=${MAX_SEARCH_LIMIT}`,
    });
    const overLimit = await context.app.inject({
      method: 'GET',
      url: `/api/v1/cards/search?q=${'a'.repeat(MAX_SEARCH_TERM_LENGTH + 1)}`,
    });
    const overMaxLimit = await context.app.inject({
      method: 'GET',
      url: `/api/v1/cards/search?q=pikachu&limit=${MAX_SEARCH_LIMIT + 1}`,
    });

    expect(atLimit.statusCode).toBe(200);
    expect(overLimit.statusCode).toBe(400);
    expect(overMaxLimit.statusCode).toBe(400);
  });

  it('documents rarity, category, the ranking and the single digit in the OpenAPI document', () => {
    const operation = document.paths['/api/v1/cards/search']?.get;
    const parameters = (operation?.parameters ?? []).flatMap((parameter) =>
      'name' in parameter ? [parameter] : [],
    );
    const generalTerm = parameters.find((parameter) => parameter.name === 'q');
    const schemas = document.components?.schemas ?? {};
    const card = schemas['CardSearchResponseDto'] as {
      properties: Record<string, { nullable?: boolean; type?: string }>;
      required: string[];
    };

    expect(generalTerm?.schema).toMatchObject({ minLength: 1, maxLength: 100 });
    expect(new RegExp((generalTerm?.schema as { pattern: string }).pattern).test('4')).toBe(true);
    expect(new RegExp((generalTerm?.schema as { pattern: string }).pattern).test('a')).toBe(false);
    expect(new RegExp((generalTerm?.schema as { pattern: string }).pattern).test('ab')).toBe(true);
    expect(operation?.description).toContain('ranked by relevance BEFORE the limit');
    expect(operation?.description).toContain('6 = 06 = 006');
    expect(operation?.description).toContain(
      'language=fr: nameFr, nameEn when a card has no French name',
    );
    expect(operation?.description).toContain('the limit is always applied after it');
    const documented = (name: string) =>
      parameters.find((parameter) => parameter.name === name)?.description ?? '';
    expect(documented('number')).toContain('a number equal to the term comes before');
    expect(documented('language')).toContain('nameFr for fr');
    expect(card.properties['category']).toMatchObject({ type: 'string' });
    expect(card.properties['rarity']).toMatchObject({ type: 'string', nullable: true });
    expect(card.required).toEqual(expect.arrayContaining(['category', 'rarity']));
    expect(Object.keys(operation?.responses ?? {})).toEqual(
      expect.arrayContaining(['200', '400', '429']),
    );
  });

  it('returns an empty array when the repository has no match', async () => {
    search.mockResolvedValueOnce([]);

    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/cards/search?number=999',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([]);
  });

  it('rejects invalid limits and conflicting q/query aliases', async () => {
    const invalidLimit = await context.app.inject({
      method: 'GET',
      url: '/api/v1/cards/search?name=Pikachu&limit=51',
    });
    const conflictingAliases = await context.app.inject({
      method: 'GET',
      url: '/api/v1/cards/search?q=Pikachu&query=Charizard',
    });

    expect(invalidLimit.statusCode).toBe(400);
    expect(conflictingAliases.statusCode).toBe(400);
  });

  it('rejects unknown parameters at the HTTP boundary', async () => {
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/v1/cards/search?name=Pikachu&unknown=value',
    });

    expect(response.statusCode).toBe(400);
  });
});
