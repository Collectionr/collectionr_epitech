// Redis names of the OCR pipeline (contract §3). The stream and its field are shared with the worker
// (OCR_JOBS_STREAM and PAYLOAD_FIELD in microservices/worker-ocr); the job record is the backend's.

export const OCR_JOBS_STREAM = 'ocr:jobs';
export const OCR_PAYLOAD_FIELD = 'payload';

export function ocrJobRecordKey(jobId: string): string {
  return `ocr:job:${jobId}`;
}
