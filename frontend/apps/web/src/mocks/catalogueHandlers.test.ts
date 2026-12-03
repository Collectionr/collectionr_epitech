// @vitest-environment node
// fetch de Node (undici) refuse le signal d'annulation de jsdom : ce test d'intégration tourne sous Node.
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  ApiError,
  CATALOG_SEARCH_PATH,
  createApiClient,
  createCatalogService,
} from '@shared/services';

import { createCatalogueHandlers } from './catalogueHandlers';

const BASE_URL = 'http://localhost/api/v1';

const server = setupServer(...createCatalogueHandlers(BASE_URL));
const client = createApiClient({
  baseUrl: BASE_URL,
  // Lu à chaque appel : MSW remplace le fetch global au démarrage du serveur, après cet import.
  fetch: (url, init) => fetch(url, init),
  createAbortController: () => new AbortController(),
});
const service = createCatalogService({ client });

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function namesFound(term: string): Promise<string[]> {
  const cards = await service.search(term);
  return cards.map(({ card }) => card.nameEn);
}

describe('handler simulé de la recherche dans le catalogue', () => {
  it('place le nom français égal au terme avant les noms qui commencent par lui', async () => {
    await expect(namesFound('dracaufeu')).resolves.toEqual([
      'Charizard',
      'Charizard ex',
      'Charizard VMAX',
    ]);
  });

  it('place les noms qui commencent par le terme avant les cartes trouvées par leur set', async () => {
    await expect(namesFound('mew')).resolves.toEqual([
      'Mew ex',
      'Mewtwo',
      'Charizard ex',
      'Pikachu',
    ]);
  });

  it('place le numéro égal au terme en tête, avant les cartes trouvées par leur set', async () => {
    await expect(namesFound('151')).resolves.toEqual(['Mew ex', 'Charizard ex', 'Pikachu']);
  });

  it.each([
    ['06', 'sv03.5-006'],
    ['004', 'base1-4'],
  ])('tient %s pour le même numéro, avec ou sans zéros', async (term, tcgdexId) => {
    const cards = await service.search(term);

    expect(cards.map(({ set, card }) => `${set.tcgdexId}-${card.number}`)).toEqual([tcgdexId]);
  });

  it('trouve une carte par un seul chiffre, son numéro en tête', async () => {
    const cards = await service.search('4');

    expect(cards.map(({ set, card }) => `${set.tcgdexId}-${card.number}`)[0]).toBe('base1-4');
  });

  it('trouve par le nom anglais, sans tenir compte de la casse', async () => {
    await expect(namesFound('BLASTO')).resolves.toEqual(['Blastoise']);
  });

  it('départage deux noms de même pertinence par l’identifiant TCGdex', async () => {
    const cards = await service.search('pikachu');

    expect(cards.map(({ set, card }) => `${set.tcgdexId}-${card.number}`)).toEqual([
      'base1-58',
      'sv03.5-025',
    ]);
  });

  it('renvoie chaque carte avec son set, sa rareté et sa catégorie (comme la PR #123)', async () => {
    const [furret] = await service.search('fouinar');

    expect(furret?.set.nameFr).toBe('Ténèbres Embrasées');
    expect(furret?.card).toMatchObject({ rarity: 'Uncommon', category: 'Pokemon' });
  });

  it('renvoie la carte à plat, avec son set imbriqué', async () => {
    const body = await client.request(`${CATALOG_SEARCH_PATH}?q=fouinar&limit=20`);

    expect(body).toEqual([
      expect.objectContaining({
        tcgdexId: 'swsh3-136',
        name: 'Furret',
        nameFr: 'Fouinar',
        category: 'Pokemon',
        rarity: 'Uncommon',
        set: expect.objectContaining({ tcgdexId: 'swsh3', abbreviationFr: null }),
      }),
    ]);
    expect(Array.isArray(body) ? body[0] : undefined).not.toHaveProperty('card');
  });

  it.each([
    ['le nom de son set', 'Ténèbres', 'swsh3'],
    ['l’abréviation de son set', 'DAA', 'swsh3'],
    ['son numéro imprimé', '025', 'sv03.5'],
  ])('trouve une carte par %s', async (_case, term, setId) => {
    const cards = await service.search(term);

    expect(cards.length).toBeGreaterThan(0);
    expect(
      cards.every(({ set, card }) => set.tcgdexId === setId || card.number.includes(term)),
    ).toBe(true);
  });

  it('renvoie une liste vide sans carte correspondante', async () => {
    await expect(service.search('zzz')).resolves.toEqual([]);
  });

  it.each([
    [
      'un terme vide',
      'q=&limit=20',
      'At least one search parameter (query, name, set or number) is required',
    ],
    [
      'une seule lettre',
      'q=a&limit=20',
      'The search term must be between 2 and 100 characters long',
    ],
    [
      'une limite trop grande',
      'q=pika&limit=51',
      'The search limit must be a whole number between 1 and 50',
    ],
  ])('refuse %s par une 400 au format du back', async (_case, query, message) => {
    const error: unknown = await client
      .request(`${CATALOG_SEARCH_PATH}?${query}`)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'Bad Request', message });
  });
});
