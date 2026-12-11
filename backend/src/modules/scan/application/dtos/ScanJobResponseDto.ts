import { ApiProperty } from '@nestjs/swagger';
import type { SubmittedScan } from '../use-cases/SubmitScanUseCase';

export class ScanJobResponseDto {
  @ApiProperty({ format: 'uuid', description: 'Identifier of the scan' })
  jobId!: string;

  @ApiProperty({ enum: ['pending'], description: 'The scan is queued for identification' })
  status!: 'pending';

  @ApiProperty({
    format: 'date-time',
    description: 'Moment after which no result will come any more',
  })
  expiresAt!: string;

  static fromScan(scan: SubmittedScan): ScanJobResponseDto {
    const dto = new ScanJobResponseDto();
    dto.jobId = scan.jobId;
    dto.status = scan.status;
    dto.expiresAt = scan.expiresAt.toISOString();
    return dto;
  }
}
