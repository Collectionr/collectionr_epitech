import { delay, http, HttpResponse } from 'msw';
import type { HttpHandler } from 'msw';

import { CATALOG_SEARCH } from '@shared/constants';
import { CATALOG_SEARCH_PATH } from '@shared/services';

import { apiError } from './apiErrors';
import { MOCK_CATALOGUE } from './data/catalogue';
import type { MockCatalogueCard } from './data/catalogue';

/** Bornes et messages du back (`CardCatalogueSearch.ts`, PR #123), en anglais comme lui. */
const MAX_SEARCH_LIMIT = 50;
const FORBIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const MESSAGES = {
  missing: 'At least one search parameter (query, name, set or number) is required',
  length: `The search term must be between ${CATALOG_SEARCH.minLength} and ${CATALOG_SEARCH.maxLength} characters long`,
  characters: 'The search term must not contain control or invisible characters',
  limit: `The search limit must be a whole number between 1 and ${MAX_SEARCH_LIMIT}`,
} as const;

/** Identifiant TCGdex d'une carte (`swsh3-20`), second critère de tri du back. */
function tcgdexIdOf({ card, set }: MockCatalogueCard): string {
  return `${set.tcgdexId}-${card.number}`;
}

/**
 * Terme général (`q`) comme le back : contenu dans le nom anglais ou français de la carte, son
 * numéro, son identifiant TCGdex, ou le nom, l'abréviation ou l'identifiant de son set.
 */
function matches(catalogueCard: MockCatalogueCard, term: string): boolean {
  const { card, set } = catalogueCard;
  const lowerTerm = term.toLocaleLowerCase('fr-FR');
  return [
    card.nameEn,
    card.nameFr,
    card.number,
    tcgdexIdOf(catalogueCard),
    set.nameEn,
    set.nameFr,
    set.abbreviationOfficial,
    set.tcgdexId,
  ].some((field) => field !== null && field.toLocaleLowerCase('fr-FR').includes(lowerTerm));
}

/**
 * Carte au format de la réponse du back (`CardSearchResponseDto`, PR #123) : à plat, set imbriqué,
 * nom dans la langue par défaut (anglais), catégorie et rareté en codes anglais comme dans
 * `CardViewDto`, sans impressions.
 */
function toSearchResponse(catalogueCard: MockCatalogueCard) {
  const { card, set } = catalogueCard;
  return {
    id: card.id,
    tcgdexId: tcgdexIdOf(catalogueCard),
    number: card.number,
    name: card.nameEn,
    nameEn: card.nameEn,
    nameFr: card.nameFr,
    category: card.category,
    rarity: card.rarity,
    set: { ...set, abbreviationFr: null },
    imageUrlEn: card.imageUrlEn,
    imageUrlFr: card.imageUrlFr,
  };
}

/**
 * Handler simulé de la recherche dans le catalogue, au contrat de la PR #123 (COLLR-459, pas encore
 * fusionnée) : terme général `q` cherché sans tenir compte de la casse mais des accents, tri par nom
 * anglais puis identifiant TCGdex, carte à plat avec son set.
 * @param baseUrl - URL de base de l'API (`/api/v1`, ou URL absolue)
 */
export function createCatalogueHandlers(baseUrl: string): HttpHandler[] {
  return [
    http.get(`${baseUrl}${CATALOG_SEARCH_PATH}`, async ({ request }) => {
      // Temps de réponse réaliste dans le navigateur (aucun sous Node, pour les tests).
      await delay();
      const query = new URL(request.url).searchParams;
      const term = (query.get('q') ?? '').trim().normalize('NFC');
      const limit = Number(query.get('limit') ?? CATALOG_SEARCH.limit);

      if (term === '') {
        return apiError(request, 400, MESSAGES.missing);
      }
      if (term.length < CATALOG_SEARCH.minLength || term.length > CATALOG_SEARCH.maxLength) {
        return apiError(request, 400, MESSAGES.length);
      }
      if (FORBIDDEN_CHARACTERS.test(term)) {
        return apiError(request, 400, MESSAGES.characters);
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
        return apiError(request, 400, MESSAGES.limit);
      }

      const found = MOCK_CATALOGUE.filter((catalogueCard) => matches(catalogueCard, term))
        .sort(
          (first, second) =>
            first.card.nameEn.localeCompare(second.card.nameEn, 'en') ||
            tcgdexIdOf(first).localeCompare(tcgdexIdOf(second), 'en'),
        )
        .slice(0, limit)
        .map(toSearchResponse);
      return HttpResponse.json(found);
    }),
  ];
}
