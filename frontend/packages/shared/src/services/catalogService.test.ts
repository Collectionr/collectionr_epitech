import { describe, expect, it, vi } from 'vitest';

import { searchResponseItem } from '../hooks/mocks/createCatalogHarness';
import { TEST_CARD, TEST_SET } from '../hooks/mocks/createCollectionHarness';
import type { ApiClient } from './apiClient';
import { createCatalogService } from './catalogService';

const EXPECTED = { card: TEST_CARD, set: TEST_SET };
/** Carte telle que la PR #123 la renvoie aujourd'hui : ni rareté ni catégorie. */
function withoutDetails(): Record<string, unknown> {
  const item = searchResponseItem(EXPECTED);
  delete item.rarity;
  delete item.category;
  return item;
}

function serviceReturning(body: unknown) {
  const client = { request: vi.fn(async () => body) } satisfies ApiClient;
  return { client, service: createCatalogService({ client }) };
}

describe('catalogService.search', () => {
  it('cherche le terme encodé sur /cards/search, 20 résultats au plus, triés en français', async () => {
    const { client, service } = serviceReturning([searchResponseItem(EXPECTED)]);

    await expect(service.search('Dracaufeu & co')).resolves.toEqual([EXPECTED]);
    expect(client.request).toHaveBeenCalledWith(
      '/cards/search?q=Dracaufeu%20%26%20co&limit=20&language=fr',
      { signal: undefined },
    );
  });

  it('lit la carte à plat et son set, sans garder les champs que le front n’utilise pas', async () => {
    const { service } = serviceReturning([searchResponseItem(EXPECTED)]);

    const [found] = await service.search('Dracaufeu');

    expect(found).toEqual(EXPECTED);
    expect(found?.card).not.toHaveProperty('tcgdexId');
    expect(found?.set).not.toHaveProperty('abbreviationFr');
  });

  it('lit la catégorie et une rareté nulle telles que la recherche les renvoie', async () => {
    const withoutRarity = {
      ...EXPECTED,
      card: { ...TEST_CARD, category: 'Trainer', rarity: null },
    };
    const { service } = serviceReturning([searchResponseItem(withoutRarity)]);

    const [found] = await service.search('Dracaufeu');

    expect(found?.card).toMatchObject({ category: 'Trainer', rarity: null });
  });

  it('accepte une carte sans rareté ni catégorie, et les laisse vides', async () => {
    const { service } = serviceReturning([withoutDetails()]);

    const [found] = await service.search('Dracaufeu');

    expect(found?.card).toMatchObject({ rarity: null, category: null, nameFr: 'Dracaufeu' });
  });

  it('transmet le signal d’annulation au client', async () => {
    const { client, service } = serviceReturning([]);
    const signal = { aborted: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };

    await service.search('Pika', { signal });

    expect(client.request).toHaveBeenCalledWith(expect.any(String), { signal });
  });

  it.each([
    ['un objet au lieu d’une liste', { items: [searchResponseItem(EXPECTED)] }],
    ['une carte incomplète', [{ id: 'x', set: TEST_SET }]],
    ['un set absent', [{ ...searchResponseItem(EXPECTED), set: undefined }]],
    ['une rareté qui n’est pas du texte', [{ ...searchResponseItem(EXPECTED), rarity: 3 }]],
  ])('refuse %s', async (_case, body) => {
    const { service } = serviceReturning(body);

    await expect(service.search('Pika')).rejects.toThrow('Réponse inattendue de /cards/search');
  });
});
