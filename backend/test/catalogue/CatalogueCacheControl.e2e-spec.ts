// Real HTTP (AppModule + configureApp, infrastructure doubles of createAuthTestApp): the headers that
// leave the catalogue search, on success and on every kind of error. The global rate limit is set to
// 4 requests so that the 5th one is a 429; the tests below run in order and count on it.
process.env.THROTTLE_LIMIT = '4';

import { createAuthTestApp } from '../auth/AuthTestDoubles';
import type { AuthTestContext } from '../auth/AuthTestDoubles';
import { CARD_REPOSITORY } from '../../src/modules/catalogue/application/ports/ICardRepository';
import type { ICardRepository } from '../../src/modules/catalogue/application/ports/ICardRepository';
import type { StandardErrorResponse } from '../../src/shared/interface/filters/AllExceptionsFilter';

const SEARCH_URL = '/api/v1/cards/search';

describe('Catalogue search: Cache-Control on success and on errors (e2e)', () => {
  let context: AuthTestContext;
  const search = jest.fn();

  beforeAll(async () => {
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

  beforeEach(() => {
    search.mockReset().mockResolvedValue([]);
  });

  it('keeps the cache policy of a successful search (200)', async () => {
    const response = await context.app.inject({ method: 'GET', url: `${SEARCH_URL}?q=pikachu` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=60');
    expect(response.json()).toEqual([]);
  });

  it('refuses the cache when the validation pipe rejects the request (400, before the handler)', async () => {
    const response = await context.app.inject({
      method: 'GET',
      url: `${SEARCH_URL}?name=Pikachu&limit=51`,
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json<StandardErrorResponse>()).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      path: `${SEARCH_URL}?name=Pikachu&limit=51`,
    });
    expect(search).not.toHaveBeenCalled();
  });

  it('refuses the cache when the search itself is invalid (400, from the use case)', async () => {
    const response = await context.app.inject({ method: 'GET', url: `${SEARCH_URL}?q=a` });

    expect(response.statusCode).toBe(400);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json<StandardErrorResponse>().message).toBe(
      'The search term must be between 2 and 100 characters long',
    );
  });

  it('refuses the cache on an unexpected error (500, simulated by the repository double)', async () => {
    search.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432'));

    const response = await context.app.inject({ method: 'GET', url: `${SEARCH_URL}?q=pikachu` });

    expect(response.statusCode).toBe(500);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json<StandardErrorResponse>();
    expect(body).toMatchObject({ statusCode: 500, message: 'An internal error occurred' });
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
  });

  it('refuses the cache when the rate limit answers (429, rejected by a guard before the handler)', async () => {
    const response = await context.app.inject({ method: 'GET', url: `${SEARCH_URL}?q=pikachu` });

    expect(response.statusCode).toBe(429);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json<StandardErrorResponse>().statusCode).toBe(429);
    expect(search).not.toHaveBeenCalled();
  });
});
