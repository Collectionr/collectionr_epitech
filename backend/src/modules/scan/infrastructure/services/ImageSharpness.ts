/** Side of the square tiles the picture is cut into, in pixels of the measured image. */
const TILE_SIZE = 64;
/** Share of the tiles that must be less detailed than the one retained as the score. */
const SCORE_PERCENTILE = 0.9;

// Variance of the Laplacian over one tile: high where there are crisp edges, near zero where the
// picture is flat or blurred.
function laplacianVariance(
  pixels: Uint8Array,
  width: number,
  left: number,
  top: number,
  right: number,
  bottom: number,
): number {
  let sum = 0;
  let sumOfSquares = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = y * width + x;
      const value =
        pixels[index - 1] +
        pixels[index + 1] +
        pixels[index - width] +
        pixels[index + width] -
        4 * pixels[index];
      sum += value;
      sumOfSquares += value * value;
    }
  }
  const count = (right - left) * (bottom - top);
  const mean = sum / count;
  return sumOfSquares / count - mean * mean;
}

/**
 * Sharpness of a greyscale picture (one byte per pixel, row by row): the Laplacian variance of its
 * most detailed regions. Measured by tiles so that a sharp card on a plain table does not look
 * blurred because most of the picture is flat.
 */
export function measureSharpness(pixels: Uint8Array, width: number, height: number): number {
  const scores: number[] = [];
  // The outer ring of pixels has no four neighbours and is left out.
  for (let top = 1; top < height - 1; top += TILE_SIZE) {
    for (let left = 1; left < width - 1; left += TILE_SIZE) {
      const right = Math.min(left + TILE_SIZE, width - 1);
      const bottom = Math.min(top + TILE_SIZE, height - 1);
      scores.push(laplacianVariance(pixels, width, left, top, right, bottom));
    }
  }
  if (scores.length === 0) {
    return 0;
  }
  scores.sort((a, b) => a - b);
  return scores[Math.floor((scores.length - 1) * SCORE_PERCENTILE)];
}
