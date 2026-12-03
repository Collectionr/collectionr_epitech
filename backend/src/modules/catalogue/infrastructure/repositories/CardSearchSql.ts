import { Prisma } from '../../../../generated/prisma/client.js';
import type { CardSearchResult } from '../../domain/entities/CardSearchResult';
import type { CardCatalogueSearch } from '../../domain/value-objects/CardCatalogueSearch';

// In a LIKE pattern, backslash is the escape character and % and _ are wildcards.
const LIKE_SPECIAL_CHARACTERS = /[\\%_]/g;

/**
 * A term is bound to ILIKE as it is: left alone, a search for %% or __ would match every card.
 * The term is searched as plain text.
 */
export function escapeLikeTerm(term: string): string {
  return term.replace(LIKE_SPECIAL_CHARACTERS, '\\$&');
}

/** One row of the search query: the card, its set (prefixed with "set") and nothing else. */
export interface CardSearchRow {
  readonly id: string;
  readonly tcgdexId: string;
  readonly number: string;
  readonly nameEn: string;
  readonly nameFr: string | null;
  readonly category: string;
  readonly rarity: string | null;
  readonly imageUrlEn: string | null;
  readonly imageUrlFr: string | null;
  readonly setId: string;
  readonly setTcgdexId: string;
  readonly setNameEn: string;
  readonly setNameFr: string | null;
  readonly abbreviationOfficial: string | null;
  readonly abbreviationFr: string | null;
}

function cardNameMatches(pattern: string): Prisma.Sql {
  return Prisma.sql`(c."nameEn" ILIKE ${pattern} OR c."nameFr" ILIKE ${pattern})`;
}

function setMatches(pattern: string): Prisma.Sql {
  return Prisma.sql`(
    s."nameEn" ILIKE ${pattern}
    OR s."nameFr" ILIKE ${pattern}
    OR s."abbreviationOfficial" ILIKE ${pattern}
    OR s."abbreviationFr" ILIKE ${pattern}
    OR s."tcgdexId" ILIKE ${pattern}
  )`;
}

const contains = (term: string): string => `%${escapeLikeTerm(term)}%`;
const startsWith = (term: string): string => `${escapeLikeTerm(term)}%`;

// Printed numbers made only of ASCII digits, at most three: 6, 06 and 006 are the same number.
const EQUIVALENT_NUMBER = /^[0-9]{1,3}$/;

/**
 * The spellings of a printed number that count as the same number. Only 1 to 3 ASCII digits are
 * padded with zeros; TG01, 0006 or any other text stands for itself. Nothing is converted in the
 * database: the stored text is compared with these strings.
 */
export function equivalentNumbers(term: string): readonly string[] {
  if (!EQUIVALENT_NUMBER.test(term)) {
    return [term];
  }
  const bare = String(Number(term));
  return [...new Set([bare, bare.padStart(2, '0'), bare.padStart(3, '0')])];
}

/** The printed number is the term (or one of its equivalent spellings); text ignores case. */
function numberEquals(term: string): Prisma.Sql {
  return EQUIVALENT_NUMBER.test(term)
    ? Prisma.sql`c."number" IN (${Prisma.join(equivalentNumbers(term))})`
    : Prisma.sql`lower(c."number") = lower(${term}::text)`;
}

/** Number filter and general term: the number contains the term, or is an equivalent spelling of it. */
function numberMatches(term: string): Prisma.Sql {
  return EQUIVALENT_NUMBER.test(term)
    ? Prisma.sql`(c."number" ILIKE ${contains(term)} OR ${numberEquals(term)})`
    : Prisma.sql`c."number" ILIKE ${contains(term)}`;
}

/** What a general term (q / query) can match: a name, a number, a TCGdex id or a set. */
function queryMatches(term: string): Prisma.Sql {
  const pattern = contains(term);
  return Prisma.sql`(
    ${cardNameMatches(pattern)}
    OR ${numberMatches(term)}
    OR c."tcgdexId" ILIKE ${pattern}
    OR ${setMatches(pattern)}
  )`;
}

/**
 * Relevance of a card for a general term, 1 (best) to 5. Applied by ORDER BY before LIMIT, so a
 * card that matches only through its set code (MEW) can never push an exact name out of the page.
 *  1. printed number equal to the term       2. English or French name equal to the term
 *  3. name starting with the term            4. name containing the term
 *  5. anything else (set name or code, TCGdex id, number containing the term)
 * Equality ignores case. Numbers are compared as text, except that 6, 06 and 006 are equal.
 */
function relevanceRank(term: string): Prisma.Sql {
  return Prisma.sql`CASE
    WHEN ${numberEquals(term)} THEN 1
    WHEN lower(c."nameEn") = lower(${term}::text) OR lower(c."nameFr") = lower(${term}::text) THEN 2
    WHEN ${cardNameMatches(startsWith(term))} THEN 3
    WHEN ${cardNameMatches(contains(term))} THEN 4
    ELSE 5
  END`;
}

/**
 * The name the cards are sorted on: the one the response shows as `name`, so the list looks sorted.
 * Same rule as LocalizedText.in(): only a missing French name (NULL) falls back on the English one,
 * an empty string is a name. The order of the text is the one of the database collation.
 */
function sortName(search: CardCatalogueSearch): Prisma.Sql {
  return search.language === 'fr'
    ? Prisma.sql`COALESCE(c."nameFr", c."nameEn")`
    : Prisma.sql`c."nameEn"`;
}

/**
 * The whole search in one parameterized query: every user value is a bound parameter, never part
 * of the SQL text. The order, each criterion deciding only between the ties of the previous one:
 *  1. the relevance level of the general term (q / query), when there is one;
 *  2. the number filter: a number equal to it (or equivalent) before a number only containing it;
 *  3. the name shown for the selected language, ascending;
 *  4. the TCGdex id, unique: it makes the order total, so two identical searches give the same page.
 */
export function buildCardSearchQuery(search: CardCatalogueSearch): Prisma.Sql {
  const conditions: Prisma.Sql[] = [];
  if (search.query !== null) {
    conditions.push(queryMatches(search.query));
  }
  if (search.name !== null) {
    conditions.push(cardNameMatches(contains(search.name)));
  }
  if (search.set !== null) {
    conditions.push(setMatches(contains(search.set)));
  }
  if (search.number !== null) {
    conditions.push(numberMatches(search.number));
  }

  const where = Prisma.join(conditions, ' AND ');
  const relevance =
    search.query === null ? Prisma.empty : Prisma.sql`${relevanceRank(search.query)},`;
  const numberOrder =
    search.number === null
      ? Prisma.empty
      : Prisma.sql`CASE WHEN ${numberEquals(search.number)} THEN 0 ELSE 1 END,`;

  return Prisma.sql`
    SELECT
      c."id", c."tcgdexId", c."number", c."nameEn", c."nameFr", c."category", c."rarity",
      c."imageUrlEn", c."imageUrlFr",
      s."id" AS "setId", s."tcgdexId" AS "setTcgdexId", s."nameEn" AS "setNameEn",
      s."nameFr" AS "setNameFr", s."abbreviationOfficial", s."abbreviationFr"
    FROM "cards" c
    JOIN "sets" s ON s."id" = c."setId"
    WHERE ${where}
    ORDER BY ${relevance} ${numberOrder} ${sortName(search)} ASC, c."tcgdexId" ASC
    LIMIT ${search.limit}::int`;
}

export function toCardSearchResult(row: CardSearchRow): CardSearchResult {
  return {
    id: row.id,
    tcgdexId: row.tcgdexId,
    number: row.number,
    nameEn: row.nameEn,
    nameFr: row.nameFr,
    category: row.category,
    rarity: row.rarity,
    imageUrlEn: row.imageUrlEn,
    imageUrlFr: row.imageUrlFr,
    set: {
      id: row.setId,
      tcgdexId: row.setTcgdexId,
      nameEn: row.setNameEn,
      nameFr: row.setNameFr,
      abbreviationOfficial: row.abbreviationOfficial,
      abbreviationFr: row.abbreviationFr,
    },
  };
}
