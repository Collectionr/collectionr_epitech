import { delay, http, HttpResponse } from 'msw';
import type { HttpHandler } from 'msw';

import { CATALOG_SEARCH } from '@shared/constants';
import { CATALOG_SEARCH_PATH } from '@shared/services';
import { isSearchableTerm } from '@shared/utils';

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

/** Identifiant TCGdex d'une carte (`swsh3-20`), dernier critère de tri du back. */
function tcgdexIdOf({ card, set }: MockCatalogueCard): string {
  return `${set.tcgdexId}-${card.number}`;
}

function lower(text: string): string {
  return text.toLocaleLowerCase('fr-FR');
}

/** Numéros faits de 1 à 3 chiffres ASCII : pour le back, 6, 06 et 006 sont le même numéro. */
const EQUIVALENT_NUMBER = /^[0-9]{1,3}$/;

/** Écritures d'un numéro imprimé qui valent ce numéro (`equivalentNumbers` du back). */
function equivalentNumbers(term: string): string[] {
  if (!EQUIVALENT_NUMBER.test(term)) {
    return [term];
  }
  const bare = String(Number(term));
  return [bare, bare.padStart(2, '0'), bare.padStart(3, '0')];
}

/** Numéro imprimé égal au terme : à une écriture équivalente près, sinon sans tenir compte de la casse. */
function numberEquals(number: string, term: string): boolean {
  return EQUIVALENT_NUMBER.test(term)
    ? equivalentNumbers(term).includes(number)
    : lower(number) === lower(term);
}

/** Noms anglais et français de la carte, en minuscules. */
function cardNames({ card }: MockCatalogueCard): string[] {
  return [card.nameEn, card.nameFr].filter((name) => name !== null).map(lower);
}

/**
 * Terme général (`q`) comme le back : contenu dans le nom anglais ou français de la carte, son
 * numéro (ou égal à une écriture équivalente), son identifiant TCGdex, ou le nom, l'abréviation ou
 * l'identifiant de son set.
 */
function matches(catalogueCard: MockCatalogueCard, term: string): boolean {
  const { card, set } = catalogueCard;
  const lowerTerm = lower(term);
  return (
    numberEquals(card.number, term) ||
    [
      card.nameEn,
      card.nameFr,
      card.number,
      tcgdexIdOf(catalogueCard),
      set.nameEn,
      set.nameFr,
      set.abbreviationOfficial,
      set.tcgdexId,
    ].some((field) => field !== null && lower(field).includes(lowerTerm))
  );
}

/**
 * Pertinence d'une carte pour le terme, de 1 (meilleure) à 5, comme `relevanceRank` du back :
 * 1. numéro égal au terme, 2. nom égal au terme, 3. nom qui commence par le terme, 4. nom qui le
 * contient, 5. le reste (set, identifiant TCGdex, numéro qui contient le terme).
 */
function relevanceOf(catalogueCard: MockCatalogueCard, term: string): number {
  const lowerTerm = lower(term);
  const names = cardNames(catalogueCard);
  if (numberEquals(catalogueCard.card.number, term)) {
    return 1;
  }
  if (names.some((name) => name === lowerTerm)) {
    return 2;
  }
  if (names.some((name) => name.startsWith(lowerTerm))) {
    return 3;
  }
  return names.some((name) => name.includes(lowerTerm)) ? 4 : 5;
}

/** Langues du catalogue : `language` choisit le nom affiché (`name`) et l'ordre alphabétique. */
type CatalogueLanguage = 'en' | 'fr';

/** Nom de la carte dans la langue demandée : le français, ou l'anglais quand il manque. */
function nameIn({ card }: MockCatalogueCard, language: CatalogueLanguage): string {
  return language === 'fr' ? (card.nameFr ?? card.nameEn) : card.nameEn;
}

/**
 * Carte au format de la réponse du back (`CardSearchResponseDto`, PR #123) : à plat, set imbriqué,
 * nom dans la langue demandée, catégorie et rareté en codes anglais comme dans `CardViewDto`, sans
 * impressions.
 */
function toSearchResponse(catalogueCard: MockCatalogueCard, language: CatalogueLanguage) {
  const { card, set } = catalogueCard;
  return {
    id: card.id,
    tcgdexId: tcgdexIdOf(catalogueCard),
    number: card.number,
    name: nameIn(catalogueCard, language),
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
 * fusionnée) : terme général `q` cherché sans tenir compte de la casse mais des accents, cartes
 * classées par pertinence puis, à pertinence égale, par nom dans la langue demandée (`language`,
 * anglais par défaut ; en français, l'anglais quand la carte n'a pas de nom français) et identifiant
 * TCGdex (avant la limite, comme le back), carte à plat avec son set.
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
      // Le back n'accepte que en (défaut) et fr ; le front envoie toujours fr.
      const language: CatalogueLanguage = query.get('language') === 'fr' ? 'fr' : 'en';

      if (term === '') {
        return apiError(request, 400, MESSAGES.missing);
      }
      if (!isSearchableTerm(term)) {
        return apiError(request, 400, MESSAGES.length);
      }
      if (FORBIDDEN_CHARACTERS.test(term)) {
        return apiError(request, 400, MESSAGES.characters);
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
        return apiError(request, 400, MESSAGES.limit);
      }

      const found = MOCK_CATALOGUE.filter((catalogueCard) => matches(catalogueCard, term))
        .map((catalogueCard) => ({ catalogueCard, relevance: relevanceOf(catalogueCard, term) }))
        .sort(
          (first, second) =>
            first.relevance - second.relevance ||
            nameIn(first.catalogueCard, language).localeCompare(
              nameIn(second.catalogueCard, language),
              'en',
            ) ||
            tcgdexIdOf(first.catalogueCard).localeCompare(tcgdexIdOf(second.catalogueCard), 'en'),
        )
        .slice(0, limit)
        .map(({ catalogueCard }) => toSearchResponse(catalogueCard, language));
      return HttpResponse.json(found);
    }),
  ];
}
