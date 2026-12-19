import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type {} from '@fastify/multipart';
import { SCAN_IMAGE_MAX_BYTES } from '../domain/rules/ScanImagePolicy';

export const SCAN_IMAGE_FIELD = 'image';

const EXPECTED = `Send a multipart/form-data request with exactly one file in the "${SCAN_IMAGE_FIELD}" field`;
const FILE_TOO_LARGE_CODE = 'FST_REQ_FILE_TOO_LARGE';

function toHttpException(error: unknown): Error {
  if (error instanceof BadRequestException) {
    return error;
  }
  if (error instanceof Error && 'code' in error && error.code === FILE_TOO_LARGE_CODE) {
    return new PayloadTooLargeException('The image must not exceed 10 MB');
  }
  // Too many parts, or a body that is not valid multipart: nothing of the parser's message is echoed.
  return new BadRequestException(EXPECTED);
}

/**
 * Reads the one file of a scan request, in memory and never beyond SCAN_IMAGE_MAX_BYTES. The file
 * name and content type sent by the client are ignored: the content alone says what it is.
 */
export async function readScanUpload(request: FastifyRequest): Promise<Buffer> {
  if (!request.isMultipart()) {
    throw new BadRequestException(EXPECTED);
  }

  let upload: Buffer | undefined;
  try {
    const parts = request.parts({
      limits: { fileSize: SCAN_IMAGE_MAX_BYTES, files: 1, fields: 0 },
    });
    for await (const part of parts) {
      if (part.type !== 'file') {
        throw new BadRequestException(EXPECTED);
      }
      // Every file part must be consumed before the next one can be read.
      const content = await part.toBuffer();
      if (part.fieldname !== SCAN_IMAGE_FIELD) {
        throw new BadRequestException(EXPECTED);
      }
      upload = content;
    }
  } catch (error) {
    throw toHttpException(error);
  }

  if (upload === undefined || upload.length === 0) {
    throw new BadRequestException(EXPECTED);
  }
  return upload;
}
