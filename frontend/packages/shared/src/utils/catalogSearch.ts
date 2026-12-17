import { CATALOG_SEARCH } from '../constants/catalog';

/** Un seul chiffre ASCII suffit à chercher un numéro imprimé (4, 9…), une seule lettre non. */
const SINGLE_DIGIT = /^[0-9]$/;

/**
 * Le terme peut être envoyé à la recherche du catalogue, selon les règles du back
 * (`CardCatalogueSearch.ts`, PR #123) : 2 à 100 caractères, ou un seul chiffre.
 * @param term - Terme sans les espaces de début et de fin
 */
export function isSearchableTerm(term: string): boolean {
  return (
    SINGLE_DIGIT.test(term) ||
    (term.length >= CATALOG_SEARCH.minLength && term.length <= CATALOG_SEARCH.maxLength)
  );
}
