/** Nombre de verrous actifs : un par Modal ouvert. */
let lockCount = 0;

/** Style en ligne avec sa priorité (`'important'` ou `''`). */
interface InlineStyle {
  value: string;
  priority: string;
}

/** Styles en ligne de `<html>` avant le premier verrou, rétablis à la levée du dernier. */
let savedStyles: { overflow: InlineStyle; paddingRight: InlineStyle } | undefined;

/** Lit un style en ligne et sa priorité. */
function readStyle(root: HTMLElement, property: string): InlineStyle {
  return {
    value: root.style.getPropertyValue(property),
    priority: root.style.getPropertyPriority(property),
  };
}

/**
 * Rétablit un style en ligne avec sa priorité ; une valeur vide retire la propriété au lieu de la
 * vider.
 */
function restoreStyle(root: HTMLElement, property: string, saved: InlineStyle) {
  if (saved.value === '') {
    root.style.removeProperty(property);
  } else {
    root.style.setProperty(property, saved.value, saved.priority);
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
 * mesurés à l'exécution, pas des valeurs du design system : ils passent par `style`. Leurs
 * valeurs d'origine sont rétablies avec leur priorité (`!important` compris).
 */
export function lockScroll(): () => void {
  const root = document.documentElement;
  if (lockCount === 0) {
    const scrollbarWidth = window.innerWidth - root.clientWidth;
    savedStyles = {
      overflow: readStyle(root, 'overflow'),
      paddingRight: readStyle(root, 'padding-right'),
    };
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
