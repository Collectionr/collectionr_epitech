import { Catch, Injectable } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AllExceptionsFilter } from '../../../../shared/interface/filters/AllExceptionsFilter';

/**
 * The error responses of the catalogue search are never to be cached.
 *
 * The success header (`public, max-age=...`) is set by @Header before the validation pipe runs, so a
 * 400 would leave with it; a 5xx or a 429 must not be served again from a cache either. A filter
 * attached to the route sees every exception of that route (guards, pipes, handler), unlike a
 * handler try/catch. It only adds the header and then lets the global filter build the response:
 * the error body stays the single standard one.
 */
@Injectable()
@Catch()
export class NoStoreExceptionsFilter extends AllExceptionsFilter {
  override async catch(exception: unknown, host: ArgumentsHost): Promise<void> {
    host.switchToHttp().getResponse<FastifyReply>().header('Cache-Control', 'no-store');
    await super.catch(exception, host);
  }
}
