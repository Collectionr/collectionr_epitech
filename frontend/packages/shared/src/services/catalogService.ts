import { CATALOG_SEARCH } from '../constants/catalog';
import type { CatalogCard } from '../types';
import type { AbortSignalLike, ApiClient, ApiPath } from './apiClient';
import { parseCardView, parseSetView } from './catalogViews';
import { parseList, readField } from './responseReaders';

/**
 * Chemin de la recherche dans le catalogue, celui de la PR #123 (COLLR-459, pas encore fusionnée
 * dans `dev`). Ce fichier est, avec le handler simulé, le seul endroit du front qui en dépend.
 */
export const CATALOG_SEARCH_PATH: ApiPath = '/cards/search';

/** Catalogue des cartes, en lecture seule. */
export interface CatalogService {
  /**
   * Cherche des cartes par nom (français ou anglais), par nom ou code de leur set, ou par numéro
   * imprimé, comme le back : sans tenir compte de la casse, mais des accents. Classées par
   * pertinence (numéro égal, nom égal, nom qui commence par le terme, nom qui le contient, le
   * reste), puis par nom français (anglais quand la carte n'en a pas).
   * @param term - Texte saisi, de 2 à 100 caractères ou un seul chiffre
   * @param options - `signal` annule la recherche devenue obsolète
   * @returns Au plus 20 cartes, avec leur set
   * @throws {ApiError} 400 si le terme est refusé
   * @throws {RequestAbortedError} Si la recherche est annulée par son signal
   */
  search(term: string, options?: { signal?: AbortSignalLike }): Promise<CatalogCard[]>;
}

/** Options de création du service. */
export interface CatalogServiceOptions {
  /** Client API de l'application */
  client: ApiClient;
}

/**
 * Résultat de recherche : la carte à plat, son set imbriqué. La PR #123 renvoie rareté et catégorie
 * au format de `CardViewDto` ; elles restent lues comme facultatives (`null` si absentes) tant
 * qu'elle n'est pas mergée.
 */
function parseCatalogCard(value: unknown, path: string): CatalogCard {
  return {
    card: parseCardView(value, path, { detailsOptional: true }),
    set: parseSetView(readField(value, 'set'), path),
  };
}

/**
 * Crée le service du catalogue.
 * @param options - Client API de l'application
 * @returns Le service, sans état : le cache est celui de TanStack Query
 */
export function createCatalogService({ client }: CatalogServiceOptions): CatalogService {
  return {
    async search(term, { signal } = {}) {
      const query = `q=${encodeURIComponent(term)}&limit=${CATALOG_SEARCH.limit}&language=${CATALOG_SEARCH.language}`;
      const body = await client.request(`${CATALOG_SEARCH_PATH}?${query}`, { signal });
      return parseList(body, CATALOG_SEARCH_PATH, (item) =>
        parseCatalogCard(item, CATALOG_SEARCH_PATH),
      );
    },
  };
}
