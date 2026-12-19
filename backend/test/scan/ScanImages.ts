import sharp from 'sharp';

/** A picture full of crisp edges, as sharp as a well-taken photo. Nothing here is a real card. */
export function detailedPicture(width = 800, height = 1100): sharp.Sharp {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      pixels.fill(
        ((x >> 3) + (y >> 3)) % 2 === 0 ? 20 : 235,
        (y * width + x) * 3,
        (y * width + x + 1) * 3,
      );
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } });
}
