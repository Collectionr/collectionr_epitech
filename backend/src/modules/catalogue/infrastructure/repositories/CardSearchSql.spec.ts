import { CardCatalogueSearch } from '../../domain/value-objects/CardCatalogueSearch';
import type { CardCatalogueSearchProps } from '../../domain/value-objects/CardCatalogueSearch';
import { buildCardSearchQuery, equivalentNumbers, escapeLikeTerm } from './CardSearchSql';

const compact = (sql: string): string => sql.replace(/\s+/g, ' ');

describe('buildCardSearchQuery', () => {
  describe('relevance ranking', () => {
    const query = buildCardSearchQuery(CardCatalogueSearch.create({ query: 'mew', limit: 20 }));
    const sql = compact(query.sql);

    it('ranks the five levels in an ORDER BY that comes before LIMIT', () => {
      const orderBy = sql.slice(sql.indexOf('ORDER BY'), sql.indexOf('LIMIT'));

      expect(orderBy).toMatch(/WHEN lower\(c\."number"\) = lower\(\?::text\) THEN 1/);
      expect(orderBy).toMatch(/lower\(c\."nameEn"\) = lower\(\?::text\) OR .* THEN 2/);
      expect(orderBy).toMatch(/WHEN \(c\."nameEn" ILIKE \? OR c\."nameFr" ILIKE \?\) THEN 3/);
      expect(orderBy).toMatch(/WHEN \(c\."nameEn" ILIKE \? OR c\."nameFr" ILIKE \?\) THEN 4/);
      expect(orderBy).toContain('ELSE 5 END, c."nameEn" ASC, c."tcgdexId" ASC');
      expect(sql.indexOf('ORDER BY')).toBeLessThan(sql.indexOf('LIMIT'));
    });

    it('binds the exact term, the prefix pattern and the contains pattern', () => {
      expect(query.values).toEqual(expect.arrayContaining(['mew', 'mew%', '%mew%']));
      expect(query.values.at(-1)).toBe(20);
    });

    it('searches names, number, TCGdex id and the set for the general term', () => {
      const where = sql.slice(sql.indexOf('WHERE'), sql.indexOf('ORDER BY'));

      for (const column of [
        'c."nameEn"',
        'c."nameFr"',
        'c."number"',
        'c."tcgdexId"',
        's."nameEn"',
        's."nameFr"',
        's."abbreviationOfficial"',
        's."abbreviationFr"',
        's."tcgdexId"',
      ]) {
        expect(where).toContain(`${column} ILIKE`);
      }
    });
  });

  it('keeps the historical order (English name, TCGdex id) without a general term', () => {
    const query = buildCardSearchQuery(CardCatalogueSearch.create({ name: 'Pikachu', limit: 5 }));
    const sql = compact(query.sql);

    expect(sql).not.toContain('CASE');
    expect(sql).toContain('ORDER BY c."nameEn" ASC, c."tcgdexId" ASC LIMIT');
    expect(query.values).toEqual(['%Pikachu%', '%Pikachu%', 5]);
  });

  it('applies name, set and number filters together, and never ranks around them', () => {
    const query = buildCardSearchQuery(
      CardCatalogueSearch.create({ query: 'mew', name: 'Pikachu', set: 'Base', number: '006' }),
    );
    const sql = compact(query.sql);
    const where = sql.slice(sql.indexOf('WHERE'), sql.indexOf('ORDER BY'));

    expect(where.match(/ AND /g)).toHaveLength(3);
    expect(where).toContain('c."number" ILIKE');
    expect(query.values).toEqual(expect.arrayContaining(['%Pikachu%', '%Base%', '%006%']));
  });

  it('compares printed numbers as text: never a numeric value, 6, 06 and 006 are spelled out', () => {
    const query = buildCardSearchQuery(CardCatalogueSearch.create({ query: '006' }));

    expect(query.values).toEqual(expect.arrayContaining(['006', '006%', '%006%', '6', '06']));
    expect(query.values).not.toContain(6);
    expect(compact(query.sql)).toContain('c."number" IN (?,?,?)');
  });

  describe('number equivalence (1 to 3 ASCII digits)', () => {
    it.each([
      ['6', ['6', '06', '006']],
      ['06', ['6', '06', '006']],
      ['006', ['6', '06', '006']],
      ['0', ['0', '00', '000']],
      ['12', ['12', '012']],
      ['123', ['123']],
    ])('%s stands for %j', (term, expected) => {
      expect(equivalentNumbers(term)).toEqual(expected);
    });

    it.each(['0006', 'TG01', '6a', 'a6', '٦', '０６', '6 ', '-6', '6.0'])(
      '%s is not padded or converted',
      (term) => {
        expect(equivalentNumbers(term)).toEqual([term]);
      },
    );

    it('keeps the SQL free of any conversion of the stored number', () => {
      for (const props of [{ query: '6' }, { number: '06' }, { number: 'TG01' }]) {
        const sql = compact(buildCardSearchQuery(CardCatalogueSearch.create(props)).sql);

        expect(sql).not.toMatch(/c\."number"\s*::|CAST|to_number/i);
      }
    });

    it('selects the equivalent spellings for the number filter, with the partial matches kept', () => {
      const query = buildCardSearchQuery(CardCatalogueSearch.create({ number: '06' }));
      const sql = compact(query.sql);

      expect(sql).toContain('(c."number" ILIKE ? OR c."number" IN (?,?,?))');
      expect(query.values).toEqual(expect.arrayContaining(['%06%', '6', '06', '006']));
    });

    it('does not select anything more for a number that is not 1 to 3 digits', () => {
      const sql = compact(buildCardSearchQuery(CardCatalogueSearch.create({ number: 'TG01' })).sql);

      expect(sql).toContain('c."number" ILIKE ?');
      expect(sql).not.toContain('c."number" IN');
    });
  });

  describe('ORDER BY', () => {
    const orderBy = (props: CardCatalogueSearchProps): string => {
      const sql = compact(buildCardSearchQuery(CardCatalogueSearch.create(props)).sql);
      return sql.slice(sql.indexOf('ORDER BY'), sql.indexOf('LIMIT')).trim();
    };

    it('ranks an exact number before a partial one when only the number filter is given', () => {
      expect(orderBy({ number: '6' })).toBe(
        'ORDER BY CASE WHEN c."number" IN (?,?,?) THEN 0 ELSE 1 END, c."nameEn" ASC, c."tcgdexId" ASC',
      );
      expect(orderBy({ number: 'TG01' })).toContain(
        'CASE WHEN lower(c."number") = lower(?::text) THEN 0 ELSE 1 END, c."nameEn"',
      );
    });

    it('puts the number rank after the five levels of q, never before', () => {
      const order = orderBy({ query: 'zzl', number: '6' });

      expect(order.indexOf('ELSE 5 END')).toBeGreaterThan(0);
      expect(order.indexOf('ELSE 5 END')).toBeLessThan(order.indexOf('THEN 0 ELSE 1 END'));
      expect(order.indexOf('THEN 0 ELSE 1 END')).toBeLessThan(order.indexOf('c."nameEn" ASC'));
    });

    it('sorts on the English name by default and for language=en', () => {
      expect(orderBy({ name: 'Pikachu' })).toBe('ORDER BY c."nameEn" ASC, c."tcgdexId" ASC');
      expect(orderBy({ name: 'Pikachu', language: 'en' })).toBe(
        'ORDER BY c."nameEn" ASC, c."tcgdexId" ASC',
      );
    });

    it('sorts on the French name, English when it is missing, for language=fr', () => {
      expect(orderBy({ name: 'Pikachu', language: 'fr' })).toBe(
        'ORDER BY COALESCE(c."nameFr", c."nameEn") ASC, c."tcgdexId" ASC',
      );
    });

    it('keeps the relevance first for language=fr', () => {
      const order = orderBy({ query: 'mew', language: 'fr' });

      expect(order.startsWith('ORDER BY CASE')).toBe(true);
      expect(
        order.endsWith('ELSE 5 END, COALESCE(c."nameFr", c."nameEn") ASC, c."tcgdexId" ASC'),
      ).toBe(true);
    });
  });

  it.each([
    ['a percent sign', '100%', '100\\%'],
    ['an underscore', 'Mr_Mime', 'Mr\\_Mime'],
    ['a backslash', 'a\\b', 'a\\\\b'],
    ['all of them', '%_\\', '\\%\\_\\\\'],
  ])('searches %s as plain text in every LIKE pattern', (_label, term, escaped) => {
    const query = buildCardSearchQuery(CardCatalogueSearch.create({ query: term, name: term }));

    expect(query.values).toEqual(expect.arrayContaining([`%${escaped}%`, `${escaped}%`]));
    expect(query.values).not.toContain(`%${term}%`);
  });

  it('never puts what the user typed in the SQL text', () => {
    const hostile = "x'); DROP TABLE cards; --";
    const query = buildCardSearchQuery(
      CardCatalogueSearch.create({ query: hostile, name: hostile, set: hostile, number: hostile }),
    );

    expect(query.sql).not.toContain('DROP');
    expect(query.sql).not.toContain("'x");
    expect(query.values).toContain(`%${hostile}%`);
  });
});

describe('escapeLikeTerm', () => {
  it('escapes the backslash first so the escapes it adds are not escaped twice', () => {
    expect(escapeLikeTerm('\\%')).toBe('\\\\\\%');
  });
});
