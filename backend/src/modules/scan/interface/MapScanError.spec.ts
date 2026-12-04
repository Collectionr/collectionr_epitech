import { ScanUnavailableError } from '../application/errors/ScanUnavailableError';
import { ScanImageRejectedError } from '../domain/errors/ScanImageRejectedError';
import { mapScanError } from './MapScanError';

describe('mapScanError', () => {
  it.each([
    [new ScanImageRejectedError('unsupported-format'), 415],
    [new ScanImageRejectedError('unreadable'), 422],
    [new ScanImageRejectedError('too-many-pixels'), 422],
    [new ScanImageRejectedError('too-small'), 422],
    [new ScanImageRejectedError('too-blurry'), 422],
    [new ScanUnavailableError(new Error('redis down')), 503],
    [new ScanUnavailableError('no error object'), 503],
  ])('maps %s to %i', (error, status) => {
    let thrown: unknown;
    try {
      mapScanError(error);
    } catch (mapped) {
      thrown = mapped;
    }
    expect(thrown).toMatchObject({ status });
  });

  it('leaves an unknown error to the caller', () => {
    expect(() => mapScanError(new Error('bug'))).not.toThrow();
  });
});
