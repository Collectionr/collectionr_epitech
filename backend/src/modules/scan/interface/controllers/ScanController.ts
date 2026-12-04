import { Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { SWAGGER_BEARER_AUTH_NAME } from '../../../../shared/bootstrap/SetupSwagger';
import { CurrentUser } from '../../../auth/interface/decorators/CurrentUser';
import { RateLimit } from '../../../auth/interface/decorators/RateLimit';
import { JwtAuthGuard } from '../../../auth/interface/guards/JwtAuthGuard';
import type { AuthenticatedUser } from '../../../auth/interface/guards/JwtAuthGuard';
import { RedisRateLimitGuard } from '../../../auth/interface/guards/RedisRateLimitGuard';
import { ScanJobResponseDto } from '../../application/dtos/ScanJobResponseDto';
import { SubmitScanUseCase } from '../../application/use-cases/SubmitScanUseCase';
import { mapScanError } from '../MapScanError';
import { readScanUpload, SCAN_IMAGE_FIELD } from '../ReadScanUpload';
import { SCAN_RATE_LIMIT } from '../ScanRateLimits';

/**
 * Receives the photo of a card. The answer is immediate (202): the identification happens in the
 * OCR worker, through the queue (CDC §4.1). Guards run before the body is read, so an upload that
 * is not authenticated or over quota is refused without being buffered.
 */
@ApiTags('Scan')
@ApiBearerAuth(SWAGGER_BEARER_AUTH_NAME)
@UseGuards(JwtAuthGuard, RedisRateLimitGuard)
@Controller('scan')
export class ScanController {
  constructor(private readonly submitScanUseCase: SubmitScanUseCase) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @RateLimit(SCAN_RATE_LIMIT)
  @ApiOperation({ summary: 'Send the photo of a card to be identified' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [SCAN_IMAGE_FIELD],
      properties: {
        [SCAN_IMAGE_FIELD]: {
          type: 'string',
          format: 'binary',
          description: 'JPEG, PNG or WebP photo of one card, 10 MB at most',
        },
      },
    },
  })
  @ApiAcceptedResponse({ description: 'Scan queued', type: ScanJobResponseDto })
  @ApiBadRequestResponse({ description: 'Not a multipart request with one "image" file' })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid or expired access token' })
  @ApiPayloadTooLargeResponse({ description: 'Image larger than 10 MB' })
  @ApiUnsupportedMediaTypeResponse({ description: 'Not a JPEG, PNG or WebP image' })
  @ApiUnprocessableEntityResponse({
    description: 'Image unreadable, too blurry, or of insufficient resolution',
  })
  @ApiTooManyRequestsResponse({ description: 'Too many scans: see the Retry-After header' })
  @ApiServiceUnavailableResponse({ description: 'The scan cannot be queued, try again later' })
  async submit(
    @CurrentUser() currentUser: AuthenticatedUser,
    // The raw request: Nest has no standard decorator for a multipart file on Fastify.
    @Req() request: FastifyRequest,
  ): Promise<ScanJobResponseDto> {
    const upload = await readScanUpload(request);
    try {
      const scan = await this.submitScanUseCase.execute({ userId: currentUser.id, upload });
      return ScanJobResponseDto.fromScan(scan);
    } catch (error) {
      mapScanError(error);
      throw error;
    }
  }
}
