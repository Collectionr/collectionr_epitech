import { measureSharpness } from './ImageSharpness';

const SIDE = 256;

function picture(valueAt: (x: number, y: number) => number): Uint8Array {
  return Uint8Array.from({ length: SIDE * SIDE }, (_, i) =>
    valueAt(i % SIDE, Math.floor(i / SIDE)),
  );
}

const checkerboard = (x: number, y: number): number => (((x >> 2) + (y >> 2)) % 2 === 0 ? 0 : 255);

describe('measureSharpness', () => {
  it('is zero on a flat picture', () => {
    expect(
      measureSharpness(
        picture(() => 128),
        SIDE,
        SIDE,
      ),
    ).toBe(0);
  });

  it('is zero on a smooth gradient, which has no edge', () => {
    expect(
      measureSharpness(
        picture((x) => x),
        SIDE,
        SIDE,
      ),
    ).toBe(0);
  });

  it('is high on crisp edges', () => {
    expect(measureSharpness(picture(checkerboard), SIDE, SIDE)).toBeGreaterThan(1000);
  });

  it('keeps the score of a detailed area surrounded by a plain background', () => {
    // A quarter of the picture is detailed: a card on a table.
    const cardOnTable = picture((x, y) =>
      x < SIDE / 2 && y < SIDE / 2 ? checkerboard(x, y) : 128,
    );

    expect(measureSharpness(cardOnTable, SIDE, SIDE)).toBeGreaterThan(1000);
  });

  it('is zero on a picture too small to have any inner pixel', () => {
    expect(measureSharpness(new Uint8Array(4), 2, 2)).toBe(0);
  });
});
