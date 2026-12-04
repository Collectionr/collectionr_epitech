/** The scan could not be stored or queued: nothing the user did wrong, trying again later can work. */
export class ScanUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The scan service is unavailable', { cause });
    this.name = 'ScanUnavailableError';
  }
}
