/**
 * Opacités normalisées entre 0 et 1, thème sombre uniquement.
 * `scrim` : fond assombri derrière une modale, appliqué à Écrin (COLLR-703, valeur validée par le PO).
 */
export const opacity = {
  lisere: 0.15,
  disabled: 0.4,
  'lisere-hover': 0.4,
  'lisere-active': 0.9,
  scrim: 0.7,
} as const;
