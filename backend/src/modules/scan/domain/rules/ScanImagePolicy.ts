// What the backend accepts as the photo of a scan (CDC §3.4.1: format, size, minimal readability).
// Product decisions that do not vary per environment, hence constants (same stance as OcrPolicy.ts).

/** Largest upload accepted (CDC §4.3: 10 Mo, also the limit of the Ingress, COLLR-566). */
export const SCAN_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Largest picture decoded, in pixels. The size in bytes does not bound it: a few kilobytes can
 * announce a huge picture that would exhaust the memory once decoded. 50 MP covers the 48 MP
 * sensors of current phones.
 */
export const SCAN_IMAGE_MAX_PIXELS = 50_000_000;

/**
 * Smallest acceptable short side, in pixels ("résolution insuffisante", CDC §3.4.1). Below it the
 * set number printed at the bottom of a card is a few pixels high. Provisional until the OCR model
 * is chosen (Gestion des Risques RT-16).
 */
export const SCAN_IMAGE_MIN_SHORT_SIDE = 480;

/**
 * Sharpness under which a photo is refused as too blurry ("image trop floue", CDC §3.4.1), on the
 * scale of the sharpness measure (ImageSharpness.ts). Deliberately low: refusing a usable photo is
 * worse than letting the worker answer "not identified". Provisional, to be calibrated on real
 * photos once the model is chosen.
 */
export const SCAN_IMAGE_MIN_SHARPNESS = 60;
