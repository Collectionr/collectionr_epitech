import { BadRequestException, Logger } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { RecordAuditEntryUseCase } from '../../../audit/application/use-cases/RecordAuditEntryUseCase';
import { NoStoreExceptionsFilter } from './NoStoreExceptionsFilter';

describe('NoStoreExceptionsFilter', () => {
  const calls: string[] = [];
  const header = jest.fn();
  const status = jest.fn();
  const send = jest.fn();
  const reply = { header, status, send };
  const host = {
    switchToHttp: () => ({
      getResponse: () => reply,
      getRequest: () => ({ method: 'GET', url: '/api/v1/cards/search?q=a' }),
    }),
  } as unknown as ArgumentsHost;
  const filter = new NoStoreExceptionsFilter({
    execute: jest.fn(),
  } as unknown as RecordAuditEntryUseCase);

  beforeEach(() => {
    calls.length = 0;
    jest.clearAllMocks();
    header.mockImplementation((name: string) => {
      calls.push(`header:${name}`);
      return reply;
    });
    status.mockImplementation((code: number) => {
      calls.push(`status:${code}`);
      return reply;
    });
    send.mockImplementation(() => {
      calls.push('send');
    });
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  it('forbids the cache, before the response is sent, and leaves the standard 4xx body', async () => {
    await filter.catch(new BadRequestException('The search term is too short'), host);

    expect(header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(calls).toEqual(['header:Cache-Control', 'status:400', 'send']);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        error: 'Bad Request',
        message: 'The search term is too short',
        path: '/api/v1/cards/search?q=a',
      }),
    );
  });

  it('does the same for an unexpected error, which stays a generic 500', async () => {
    await filter.catch(new Error('connect ECONNREFUSED 10.0.0.5:5432'), host);

    expect(header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(status).toHaveBeenCalledWith(500);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 500, message: 'An internal error occurred' }),
    );
  });
});
