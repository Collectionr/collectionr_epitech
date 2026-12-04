import {
  ServiceUnavailableException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ScanUnavailableError } from '../application/errors/ScanUnavailableError';
import { ScanImageRejectedError } from '../domain/errors/ScanImageRejectedError';

/**
 * Translates the errors of the scan module into HTTP exceptions (ADR-006). Anything unrecognized is
 * left to the caller to rethrow and stays a generic 500.
 */
export function mapScanError(error: unknown): void {
  if (error instanceof ScanImageRejectedError) {
    if (error.reason === 'unsupported-format') {
      throw new UnsupportedMediaTypeException(error.message);
    }
    throw new UnprocessableEntityException(error.message);
  }
  if (error instanceof ScanUnavailableError) {
    // The cause is logged server-side by AllExceptionsFilter, the client gets a generic 503.
    const cause = error.cause instanceof Error ? error.cause.message : 'unknown cause';
    throw new ServiceUnavailableException(`${error.message}: ${cause}`);
  }
}
