/** Nombre de verrous actifs : un par Modal ouvert. */
let lockCount = 0;

/** Styles en ligne de `<html>` avant le premier verrou, rétablis à la levée du dernier. */
let savedStyles: { overflow: string; paddingRight: string } | undefined;

/** Rétablit un style en ligne ; une valeur vide retire la propriété au lieu de la vider. */
function restoreStyle(root: HTMLElement, property: string, value: string) {
  if (value === '') {
    root.style.removeProperty(property);
  } else {
    root.style.setProperty(property, value);
  }
}

/**
 * Bloque le défilement de la page et rend une fonction qui lève ce verrou.
 *
 * Les verrous sont comptés : la page n'est rétablie qu'à la levée du dernier, que les Modals
 * se succèdent ou se superposent. La fonction rendue est sans effet après son premier appel,
 * pour qu'une levée en double ne libère pas le verrou d'un autre Modal.
 *
 * La largeur de la barre de défilement, qui disparaît avec `overflow: hidden`, est ajoutée au
 * padding droit de `<html>` : le contenu ne se décale pas à l'ouverture. Ces deux styles sont
 * mesurés à l'exécution, pas des valeurs du design system : ils passent par `style`.
 */
export function lockScroll(): () => void {
  const root = document.documentElement;
  if (lockCount === 0) {
    const scrollbarWidth = window.innerWidth - root.clientWidth;
    savedStyles = { overflow: root.style.overflow, paddingRight: root.style.paddingRight };
    if (scrollbarWidth > 0) {
      const paddingRight = Number.parseFloat(getComputedStyle(root).paddingRight) || 0;
      root.style.paddingRight = `${paddingRight + scrollbarWidth}px`;
    }
    root.style.overflow = 'hidden';
  }
  lockCount += 1;

  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    lockCount -= 1;
    if (lockCount === 0 && savedStyles !== undefined) {
      restoreStyle(root, 'overflow', savedStyles.overflow);
      restoreStyle(root, 'padding-right', savedStyles.paddingRight);
      savedStyles = undefined;
    }
  };
}
