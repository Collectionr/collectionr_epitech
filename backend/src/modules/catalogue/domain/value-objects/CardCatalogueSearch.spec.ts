import { InvalidCardSearchError } from '../errors/InvalidCardSearchError';
import { CardCatalogueSearch } from './CardCatalogueSearch';

describe('CardCatalogueSearch', () => {
  it('accepts a general query and the default limit', () => {
    const search = CardCatalogueSearch.create({ query: 'chariz' });

    expect(search.query).toBe('chariz');
    expect(search.limit).toBe(20);
    expect(search.language).toBe('en');
  });

  it('accepts independent name, set and number filters', () => {
    const search = CardCatalogueSearch.create({
      name: 'Charizard',
      set: 'Darkness',
      number: '006',
      language: 'fr',
      limit: 10,
    });

    expect(search.name).toBe('Charizard');
    expect(search.set).toBe('Darkness');
    expect(search.number).toBe('006');
    expect(search.language).toBe('fr');
    expect(search.limit).toBe(10);
  });

  it('accepts a one-character printed card number', () => {
    expect(CardCatalogueSearch.create({ number: '6' }).number).toBe('6');
  });

  describe('a single character as general term (q / query)', () => {
    it.each(['0', '1', '4', '9', '12', '006'])(
      'accepts the number %s and keeps it as text',
      (term) => {
        expect(CardCatalogueSearch.create({ query: term }).query).toBe(term);
      },
    );

    it('trims the spaces around a single digit', () => {
      expect(CardCatalogueSearch.create({ query: '  4 ' }).query).toBe('4');
    });

    it.each(['a', 'M', 'é', '!', '%', '٣', '４'])('refuses the single character %s', (term) => {
      expect(() => CardCatalogueSearch.create({ query: term })).toThrow(InvalidCardSearchError);
    });

    it.each(['', '   '])('refuses the empty query "%s"', (term) => {
      expect(() => CardCatalogueSearch.create({ query: term })).toThrow(
        'At least one search parameter',
      );
    });

    it('still refuses a single digit for name and set', () => {
      expect(() => CardCatalogueSearch.create({ name: '4' })).toThrow(InvalidCardSearchError);
      expect(() => CardCatalogueSearch.create({ set: '4' })).toThrow(InvalidCardSearchError);
    });

    it('does not let the number filter relax the rule for the query', () => {
      expect(() => CardCatalogueSearch.create({ query: 'a', number: 'a' })).toThrow(
        InvalidCardSearchError,
      );
    });

    it('keeps the maximum length', () => {
      expect(() => CardCatalogueSearch.create({ query: '4'.repeat(100) })).not.toThrow();
      expect(() => CardCatalogueSearch.create({ query: '4'.repeat(101) })).toThrow(
        InvalidCardSearchError,
      );
    });
  });

  it('trims and normalizes accents', () => {
    const decomposed = 'Pokemon'.replace('e', 'e\u0301');
    const search = CardCatalogueSearch.create({ name: `  ${decomposed}  ` });

    expect(search.name).toBe('Pok\u00e9mon');
  });

  it('rejects an empty request', () => {
    expect(() => CardCatalogueSearch.create({ query: '   ' })).toThrow(InvalidCardSearchError);
  });

  describe('control and invisible characters (same rule as CardNameSearch)', () => {
    const criteria = ['query', 'name', 'set', 'number'] as const;

    it.each([
      ['a control character', 'Pika\u0000chu'],
      ['a zero-width character', 'Pika\u200bchu'],
      ['a line separator', 'Pika\u2028chu'],
    ])('refuses %s in every criterion', (_label, term) => {
      for (const criterion of criteria) {
        expect(() => CardCatalogueSearch.create({ [criterion]: term })).toThrow(
          'must not contain control or invisible characters',
        );
      }
    });
  });

  it('rejects invalid terms and limits', () => {
    expect(() => CardCatalogueSearch.create({ query: 'a' })).toThrow(InvalidCardSearchError);
    expect(() => CardCatalogueSearch.create({ query: 'Pika\u0000chu' })).toThrow(
      InvalidCardSearchError,
    );
    expect(() => CardCatalogueSearch.create({ query: 'Pikachu', limit: 51 })).toThrow(
      InvalidCardSearchError,
    );
  });
});
