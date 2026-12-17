import { describe, expect, it } from 'vitest';

import { CATALOG_SEARCH } from '../constants/catalog';
import { isSearchableTerm } from './catalogSearch';

describe('isSearchableTerm', () => {
  it.each([
    ['un seul chiffre', '4'],
    ['deux caractères', 'dr'],
    ['deux chiffres', '06'],
    ['la longueur maximale', 'a'.repeat(CATALOG_SEARCH.maxLength)],
  ])('accepte %s', (_case, term) => {
    expect(isSearchableTerm(term)).toBe(true);
  });

  it.each([
    ['un terme vide', ''],
    ['une seule lettre', 'a'],
    ['un seul caractère qui n’est pas un chiffre ASCII', '٤'],
    ['un terme trop long', 'a'.repeat(CATALOG_SEARCH.maxLength + 1)],
  ])('refuse %s', (_case, term) => {
    expect(isSearchableTerm(term)).toBe(false);
  });
});
