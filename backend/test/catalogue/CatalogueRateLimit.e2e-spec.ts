// Real HTTP (AppModule + configureApp, infrastructure doubles of createAuthTestApp): what the catalogue
// search answers when the global rate limit is reached. Own file, so own application and own counter
// (in memory, read from THROTTLE_LIMIT when the application starts): the test needs no other test.
process.env.THROTTLE_LIMIT = '2';

import { createAuthTestApp } from '../auth/AuthTestDoubles';
import type { AuthTestContext } from '../auth/AuthTestDoubles';
import { CARD_REPOSITORY } from '../../src/modules/catalogue/application/ports/ICardRepository';
import type { ICardRepository } from '../../src/modules/catalogue/application/ports/ICardRepository';
import type { StandardErrorResponse } from '../../src/shared/interface/filters/AllExceptionsFilter';

const SEARCH_URL = '/api/v1/cards/search?q=pikachu';
const ALLOWED_REQUESTS = 2;

describe('Catalogue search: rate limit (e2e)', () => {
  let context: AuthTestContext;
  const search = jest.fn();

  beforeAll(async () => {
    search.mockResolvedValue([]);
    const repository: ICardRepository = {
      findById: jest.fn(),
      findBySetId: jest.fn(),
      searchByName: jest.fn(),
      search,
    };
    context = await createAuthTestApp({
      overrides: [{ token: CARD_REPOSITORY, value: repository }],
    });
  });

  afterAll(async () => {
    await context.app.close();
  });

  it('answers 429 with no-store once the allowed requests are used, without reaching the search', async () => {
    for (let request = 1; request <= ALLOWED_REQUESTS; request++) {
      const allowed = await context.app.inject({ method: 'GET', url: SEARCH_URL });

      expect(allowed.statusCode).toBe(200);
      expect(allowed.headers['cache-control']).toBe('public, max-age=60');
    }

    const limited = await context.app.inject({ method: 'GET', url: SEARCH_URL });

    expect(limited.statusCode).toBe(429);
    expect(limited.headers['cache-control']).toBe('no-store');
    expect(limited.json<StandardErrorResponse>()).toMatchObject({
      statusCode: 429,
      path: SEARCH_URL,
    });
    expect(search).toHaveBeenCalledTimes(ALLOWED_REQUESTS);
  });
});
