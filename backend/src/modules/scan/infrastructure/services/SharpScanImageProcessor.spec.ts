import sharp from 'sharp';
import { detailedPicture } from '../../../../../test/scan/ScanImages';
import { assertScanImageReadable } from '../../domain/rules/AssertScanImageReadable';
import { SharpScanImageProcessor } from './SharpScanImageProcessor';

describe('SharpScanImageProcessor', () => {
  const processor = new SharpScanImageProcessor();

  it.each([
    ['JPEG', (): Promise<Buffer> => detailedPicture().jpeg().toBuffer()],
    ['PNG', (): Promise<Buffer> => detailedPicture().png().toBuffer()],
    ['WebP', (): Promise<Buffer> => detailedPicture().webp().toBuffer()],
  ])('turns a sharp %s into a readable JPEG', async (_format, upload) => {
    const image = await processor.process(await upload());

    expect(image.mimeType).toBe('image/jpeg');
    expect((await sharp(image.content).metadata()).format).toBe('jpeg');
    expect(image.quality).toMatchObject({ width: 800, height: 1100 });
    expect(() => assertScanImageReadable(image.quality)).not.toThrow();
  });

  it('rates a blurred picture as too blurry', async () => {
    const image = await processor.process(await detailedPicture().blur(12).jpeg().toBuffer());

    expect(() => assertScanImageReadable(image.quality)).toThrow('too blurry');
  });

  it('removes the metadata of the photo, and applies its orientation first', async () => {
    const upload = await detailedPicture(1100, 800)
      .withExif({ IFD0: { Copyright: 'someone' }, IFD3: { GPSLatitudeRef: 'N' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();

    const image = await processor.process(upload);
    const stored = await sharp(image.content).metadata();

    expect(stored.exif).toBeUndefined();
    expect(stored.orientation).toBeUndefined();
    expect([stored.width, stored.height]).toEqual([800, 1100]);
  });

  it('shrinks a large photo, and reports the size it was received at', async () => {
    const upload = await detailedPicture(3000, 4000).jpeg().toBuffer();

    const image = await processor.process(upload);
    const stored = await sharp(image.content).metadata();

    expect([stored.width, stored.height]).toEqual([1536, 2048]);
    expect(image.quality).toMatchObject({ width: 3000, height: 4000 });
  });

  it('refuses a format it does not accept, without decoding it', async () => {
    const gif = await detailedPicture().gif().toBuffer();

    await expect(processor.process(gif)).rejects.toMatchObject({ reason: 'unsupported-format' });
  });

  it('refuses a file that only starts like an image', async () => {
    const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('not a picture')]);

    await expect(processor.process(fake)).rejects.toMatchObject({ reason: 'unreadable' });
  });

  it('refuses a truncated file', async () => {
    const whole = await detailedPicture().jpeg().toBuffer();

    await expect(processor.process(whole.subarray(0, whole.length / 2))).rejects.toMatchObject({
      reason: 'unreadable',
    });
  });

  it('refuses a picture with too many pixels, however small the file', async () => {
    const huge = await sharp({
      create: { width: 8000, height: 7000, channels: 3, background: '#000000' },
      limitInputPixels: false,
    })
      .png()
      .toBuffer();

    await expect(processor.process(huge)).rejects.toMatchObject({ reason: 'too-many-pixels' });
  });
});
