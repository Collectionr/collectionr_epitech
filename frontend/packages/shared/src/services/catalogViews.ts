import type { CardView, SetView, VariantView } from '../types';
import {
  readNullableString,
  readOptionalString,
  readString,
  readStringArray,
  requireFields,
} from './responseReaders';

/**
 * Lecture des vues du catalogue (`CardViewDto`, `SetViewDto`, `VariantViewDto`), communes aux
 * cartes d'une collection et aux résultats de recherche.
 */

/** Options de lecture d'une carte du catalogue. */
interface CardViewOptions {
  /**
   * Catégorie et rareté facultatives : absentes, elles valent `null`. Pour un résultat de
   * recherche, tant que la PR #123 (COLLR-459), qui les renvoie, n'est pas mergée.
   */
  detailsOptional?: boolean;
}

/**
 * Carte du catalogue : `CardViewDto` d'une ligne de collection, ou carte à plat d'un résultat de
 * recherche (avec `detailsOptional`).
 * @throws {TypeError} Si la forme n'est pas celle attendue
 */
export function parseCardView(
  value: unknown,
  path: string,
  { detailsOptional = false }: CardViewOptions = {},
): CardView {
  return requireFields(
    {
      id: readString(value, 'id'),
      number: readString(value, 'number'),
      nameEn: readString(value, 'nameEn'),
      nameFr: readNullableString(value, 'nameFr'),
      category: detailsOptional
        ? readOptionalString(value, 'category')
        : readString(value, 'category'),
      rarity: detailsOptional
        ? readOptionalString(value, 'rarity')
        : readNullableString(value, 'rarity'),
      imageUrlEn: readNullableString(value, 'imageUrlEn'),
      imageUrlFr: readNullableString(value, 'imageUrlFr'),
    },
    path,
  );
}

/**
 * Set d'une carte.
 * @throws {TypeError} Si la forme n'est pas celle du `SetViewDto`
 */
export function parseSetView(value: unknown, path: string): SetView {
  return requireFields(
    {
      id: readString(value, 'id'),
      tcgdexId: readString(value, 'tcgdexId'),
      nameEn: readString(value, 'nameEn'),
      nameFr: readNullableString(value, 'nameFr'),
      abbreviationOfficial: readNullableString(value, 'abbreviationOfficial'),
    },
    path,
  );
}

/**
 * Impression d'une carte.
 * @throws {TypeError} Si la forme n'est pas celle du `VariantViewDto`
 */
export function parseVariantView(value: unknown, path: string): VariantView {
  return requireFields(
    {
      id: readString(value, 'id'),
      type: readString(value, 'type'),
      subtype: readNullableString(value, 'subtype'),
      size: readString(value, 'size'),
      stamps: readStringArray(value, 'stamps'),
      foil: readNullableString(value, 'foil'),
    },
    path,
  );
}
