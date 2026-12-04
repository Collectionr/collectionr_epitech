import { detectScanImageFormat } from './DetectScanImageFormat';

const bytes = (...values: number[]): Buffer => Buffer.from(values);

describe('detectScanImageFormat', () => {
  it('recognises a JPEG', () => {
    expect(detectScanImageFormat(bytes(0xff, 0xd8, 0xff, 0xe0, 0x00))).toBe('image/jpeg');
  });

  it('recognises a PNG', () => {
    expect(detectScanImageFormat(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe(
      'image/png',
    );
  });

  it('recognises a WebP', () => {
    expect(detectScanImageFormat(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
  });

  it.each([
    ['an empty file', Buffer.alloc(0)],
    ['a GIF', Buffer.from('GIF89a', 'latin1')],
    ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['another RIFF file', Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1')],
    ['a TIFF', bytes(0x49, 0x49, 0x2a, 0x00)],
    ['a truncated PNG signature', bytes(0x89, 0x50, 0x4e, 0x47)],
  ])('refuses %s', (_label, content) => {
    expect(detectScanImageFormat(content)).toBeNull();
  });
});
