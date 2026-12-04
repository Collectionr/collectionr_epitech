import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisModule } from '../../shared/infrastructure/redis/RedisModule';
import { AuthModule } from '../auth/AuthModule';
import { OCR_JOB_QUEUE } from './application/ports/IOcrJobQueue';
import { SCAN_IMAGE_PROCESSOR } from './application/ports/IScanImageProcessor';
import { SCAN_IMAGE_STORE } from './application/ports/IScanImageStore';
import { CleanupOrphanOcrJobsUseCase } from './application/use-cases/CleanupOrphanOcrJobsUseCase';
import { SubmitScanUseCase } from './application/use-cases/SubmitScanUseCase';
import { RedisOcrJobQueue } from './infrastructure/queue/RedisOcrJobQueue';
import { OcrCleanupScheduler } from './infrastructure/services/OcrCleanupScheduler';
import { SharpScanImageProcessor } from './infrastructure/services/SharpScanImageProcessor';
import {
  OCR_SHARED_DIR,
  SharedVolumeScanImageStore,
} from './infrastructure/storage/SharedVolumeScanImageStore';
import { ScanController } from './interface/controllers/ScanController';

/**
 * The backend side of the scan of a card (COLLR-420): reception of the photo, Shared Volume and OCR
 * queue, following the contract with the worker (COLLR-622). AuthModule provides the guard of the
 * route; the rate limiting guard needs the Redis client.
 */
@Module({
  imports: [AuthModule, RedisModule],
  controllers: [ScanController],
  providers: [
    SubmitScanUseCase,
    CleanupOrphanOcrJobsUseCase,
    OcrCleanupScheduler,
    { provide: SCAN_IMAGE_PROCESSOR, useClass: SharpScanImageProcessor },
    { provide: SCAN_IMAGE_STORE, useClass: SharedVolumeScanImageStore },
    { provide: OCR_JOB_QUEUE, useClass: RedisOcrJobQueue },
    {
      provide: OCR_SHARED_DIR,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): string =>
        configService.getOrThrow<string>('OCR_SHARED_DIR'),
    },
  ],
})
export class ScanModule {}
