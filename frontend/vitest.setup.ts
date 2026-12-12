import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// Les pages sont chargées à la demande (lazy) et transformées par Vite à leur premier import :
// dans un worker froid, sous la charge de la suite complète, cela dépasse parfois la seconde
// d'attente par défaut des requêtes `findBy`. Ce délai ne ralentit que les tests qui échouent.
configure({ asyncUtilTimeout: 3000 });

// Démonte les rendus de Testing Library après chaque test. Testing Library ne le fait seul que
// si `afterEach` est global, ce qui n'est pas le cas ici (Vitest tourne sans `globals`).
afterEach(() => {
  cleanup();
});

// jsdom 20 connaît l'élément <dialog> et son attribut `open`, mais n'implémente ni showModal() ni
// close(). Polyfill minimal, pour le Modal : showModal() pose `open` (et refuse un dialog hors du
// document, comme le navigateur) ; close() retire `open` puis émet `close` dans une tâche suivante,
// comme le navigateur. Il ne simule rien d'autre : ni top layer, ni piège du focus, ni Échap, ni
// fond inerte. Les tests émettent eux-mêmes les événements du navigateur (`cancel`, `close`).
if (
  typeof HTMLDialogElement !== 'undefined' &&
  typeof HTMLDialogElement.prototype.showModal !== 'function'
) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    if (!this.isConnected) {
      throw new DOMException('Le dialog doit être dans le document.', 'InvalidStateError');
    }
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) {
      return;
    }
    this.removeAttribute('open');
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
}
