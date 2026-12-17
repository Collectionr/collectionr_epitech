import { StrictMode, useState } from 'react';
import type { ReactNode } from 'react';

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { FormField } from '@/components/molecules';

import { Modal } from './Modal';
import type { ModalConfirmTone } from './Modal';

const TITLE = 'Renommer la collection';

function getDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog');
  if (dialog === null) {
    throw new Error('Dialog non rendu');
  }
  return dialog;
}

/** Émet `cancel` comme le navigateur à l'appui sur Échap ; rend true si le Modal l'a annulé. */
function pressEscape(cancelable = true): boolean {
  const event = new Event('cancel', { cancelable });
  act(() => {
    getDialog().dispatchEvent(event);
  });
  return event.defaultPrevented;
}

/** Appui et relâchement sur le fond : la cible des deux événements est le dialog lui-même. */
function clickBackdrop() {
  fireEvent.pointerDown(getDialog());
  fireEvent.click(getDialog());
}

/**
 * Simule une animation de sortie en cours sur le dialog : `close()` attend `finish()`.
 * `stop()` retire la simulation : les fermetures suivantes n'ont plus d'animation.
 * Posée sur `HTMLDialogElement.prototype`, elle vaut aussi pour un dialog pas encore rendu.
 */
function holdExitAnimation(target: object) {
  let resolveExit: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  Object.defineProperty(target, 'getAnimations', {
    configurable: true,
    value: () => [{ finished }],
  });
  return {
    async finish() {
      await act(async () => {
        resolveExit();
        await finished;
      });
    },
    stop() {
      Reflect.deleteProperty(target, 'getAnimations');
    },
  };
}

/** Champ hors du Modal, qui peut prendre le focus pendant sa sortie (écran qui focalise un champ). */
function ModalWithOtherField({ open, mounted = true }: { open: boolean; mounted?: boolean }) {
  return (
    <>
      <button type="button">Ouvrir</button>
      <input aria-label="Autre champ" />
      {mounted && <Modal open={open} onClose={vi.fn()} title={TITLE} />}
    </>
  );
}

/** Modal contrôlé par un état local, ouvert par un bouton déclencheur, comme dans un écran. */
function ControlledModal({
  dismissible,
  children,
}: {
  dismissible?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Ouvrir
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={TITLE} dismissible={dismissible}>
        {children}
      </Modal>
    </>
  );
}

/** Place le focus sur le déclencheur puis clique dessus, comme au clavier ou à la souris. */
function openFromTrigger(): HTMLElement {
  const trigger = screen.getByRole('button', { name: 'Ouvrir' });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  return trigger;
}

function confirmProps(overrides: { tone?: ModalConfirmTone; dismissible?: boolean } = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    title: 'Supprimer la collection ?',
    variant: 'confirm' as const,
    message: 'La collection et ses 102 cartes seront supprimées définitivement.',
    confirmLabel: 'Supprimer la collection',
    onConfirm: vi.fn(),
    ...overrides,
  };
}

const root = document.documentElement;

beforeEach(() => {
  // jsdom ne calcule aucune mise en page (clientWidth vaut 0) : par défaut, pas de barre de
  // défilement, la largeur du contenu est celle de la fenêtre.
  vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(window.innerWidth);
});

afterEach(() => {
  vi.restoreAllMocks();
  root.removeAttribute('style');
});

describe('Modal : ouverture et fermeture', () => {
  it('ouvre le dialog avec showModal() et le ferme avec close()', () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    const close = vi.spyOn(HTMLDialogElement.prototype, 'close');
    const { rerender } = render(<Modal open={false} onClose={vi.fn()} title={TITLE} />);

    expect(getDialog().open).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(showModal).not.toHaveBeenCalled();

    rerender(<Modal open onClose={vi.fn()} title={TITLE} />);

    expect(showModal).toHaveBeenCalledOnce();
    expect(getDialog().open).toBe(true);
    expect(screen.getByRole('dialog', { name: TITLE })).toBe(getDialog());

    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);

    expect(close).toHaveBeenCalledOnce();
    expect(getDialog().open).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('attend la fin de l’animation de sortie avant close(), et l’annule s’il se rouvre', async () => {
    const { rerender } = render(<Modal open onClose={vi.fn()} title={TITLE} />);
    const exit = holdExitAnimation(getDialog());

    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    expect(getDialog().className).toContain('animate-fade-out');
    expect(getDialog().open).toBe(true);

    rerender(<Modal open onClose={vi.fn()} title={TITLE} />);
    expect(getDialog().className).toContain('animate-modal-in');
    await exit.finish();

    expect(getDialog().open).toBe(true);
  });

  it('se ferme à la fin de l’animation de sortie', async () => {
    const { rerender } = render(<Modal open onClose={vi.fn()} title={TITLE} />);
    const exit = holdExitAnimation(getDialog());

    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    expect(getDialog().open).toBe(true);
    await exit.finish();

    expect(getDialog().open).toBe(false);
  });

  it('applique le fond élevé, le liséré, le radius 0, le fond assombri et la largeur sm par défaut', () => {
    render(<Modal open onClose={vi.fn()} title={TITLE} />);

    const classes = getDialog().className.split(' ');
    for (const className of [
      'bg-ecrin-elevated',
      'border',
      'border-lisere',
      'rounded-none',
      'p-0',
      'backdrop:bg-ecrin/scrim',
      'max-w-modal-sm',
      'animate-modal-in',
      'backdrop:animate-fade-in',
    ]) {
      expect(classes).toContain(className);
    }
    expect(getDialog().outerHTML).not.toContain('style=');
    expect(getDialog().outerHTML).not.toContain('shadow');
  });

  it('applique la largeur md', () => {
    render(<Modal open onClose={vi.fn()} title={TITLE} size="md" />);

    expect(getDialog().className).toContain('max-w-modal-md');
    expect(getDialog().className).not.toContain('max-w-modal-sm');
  });
});

describe('Modal : nom et description accessibles', () => {
  it('relie le titre par aria-labelledby et la description par aria-describedby', () => {
    render(
      <Modal
        open
        onClose={vi.fn()}
        title={TITLE}
        description="Le nouveau nom apparaît dans Ma Collection."
      />,
    );

    const dialog = screen.getByRole('dialog', { name: TITLE });
    const titleId = dialog.getAttribute('aria-labelledby') ?? '';
    const descriptionId = dialog.getAttribute('aria-describedby') ?? '';
    expect(titleId).not.toBe('');
    expect(document.getElementById(titleId)?.textContent).toBe(TITLE);
    expect(document.getElementById(descriptionId)?.textContent).toBe(
      'Le nouveau nom apparaît dans Ma Collection.',
    );
    expect(titleId).not.toBe(descriptionId);
  });

  it('n’a pas d’aria-describedby sans description', () => {
    render(<Modal open onClose={vi.fn()} title={TITLE} />);

    expect(getDialog().hasAttribute('aria-describedby')).toBe(false);
  });

  it('rend le contenu et les actions fournis', () => {
    render(
      <Modal open onClose={vi.fn()} title={TITLE} actions={<button type="button">Valider</button>}>
        <p>Contenu</p>
      </Modal>,
    );

    expect(screen.getByText('Contenu')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Valider' })).toBeTruthy();
  });

  it('variante confirm : alertdialog nommé par le titre et décrit par le message', () => {
    const props = confirmProps();
    render(<Modal {...props} />);

    const dialog = screen.getByRole('alertdialog', { name: props.title });
    expect(
      document.getElementById(dialog.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(props.message);
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeTruthy();
    expect(screen.getByRole('button', { name: props.confirmLabel })).toBeTruthy();
  });

  it('variante confirm : « Annuler » en ghost, l’action en primary par défaut ou en danger', () => {
    const { rerender } = render(<Modal {...confirmProps()} />);

    expect(screen.getByRole('button', { name: 'Annuler' }).className).toContain('bg-transparent');
    expect(screen.getByRole('button', { name: 'Supprimer la collection' }).className).toContain(
      'bg-signal',
    );

    rerender(<Modal {...confirmProps({ tone: 'danger' })} />);

    expect(screen.getByRole('button', { name: 'Supprimer la collection' }).className).toContain(
      'text-alerte',
    );
  });

  it('variante confirm : appelle onConfirm au clic sur l’action, sans fermer', () => {
    const props = confirmProps();
    render(<Modal {...props} />);

    fireEvent.click(screen.getByRole('button', { name: props.confirmLabel }));

    expect(props.onConfirm).toHaveBeenCalledOnce();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('variante confirm : libellé de chargement de l’action, sans spinner', () => {
    render(
      <Modal
        {...confirmProps({ tone: 'danger' })}
        confirmLoading
        confirmLoadingLabel="Suppression…"
      />,
    );

    const action = screen.getByRole('button', { name: /Suppression…/ });
    expect(action.getAttribute('aria-busy')).toBe('true');
    expect(action.outerHTML).not.toContain('animate');
  });

  it('refuse à la compilation un chargement sans libellé, et du contenu libre en confirm', () => {
    const loading = (
      // @ts-expect-error confirmLoadingLabel est obligatoire avec confirmLoading.
      <Modal {...confirmProps()} confirmLoading />
    );
    const children = (
      // @ts-expect-error La variante confirm n'accepte que son message.
      <Modal {...confirmProps()}>
        <p>Contenu</p>
      </Modal>
    );

    expect(loading).toBeDefined();
    expect(children).toBeDefined();
  });
});

describe('Modal : focus', () => {
  it('place le focus initial sur le premier champ du contenu', () => {
    render(
      <Modal
        open
        onClose={vi.fn()}
        title={TITLE}
        actions={<button type="button">Enregistrer</button>}
      >
        <FormField label="Nom de la collection" />
      </Modal>,
    );

    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Nom de la collection' }),
    );
  });

  it('sans champ, place le focus initial sur le premier élément focusable', () => {
    render(
      <Modal open onClose={vi.fn()} title={TITLE} actions={<button type="button">OK</button>}>
        <p>Aucun champ</p>
      </Modal>,
    );

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fermer' }));
  });

  it('ignore un premier champ désactivé par son fieldset', () => {
    render(
      <Modal open onClose={vi.fn()} title={TITLE}>
        <fieldset disabled>
          <input aria-label="Champ verrouillé" />
        </fieldset>
        <input aria-label="Champ libre" />
      </Modal>,
    );

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Champ libre' }));
  });

  it('ignore un premier champ masqué ou inerte', () => {
    render(
      <Modal open onClose={vi.fn()} title={TITLE}>
        <div hidden>
          <input aria-label="Champ masqué" />
        </div>
        <div inert>
          <input aria-label="Champ inerte" />
        </div>
        <input aria-label="Champ visible" />
      </Modal>,
    );

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Champ visible' }));
  });

  it('passe au champ suivant quand un champ refuse le focus', () => {
    const { rerender } = render(
      <Modal open={false} onClose={vi.fn()} title={TITLE}>
        <input aria-label="Champ refusant" />
        <input aria-label="Champ suivant" />
      </Modal>,
    );
    vi.spyOn(
      screen.getByRole('textbox', { name: 'Champ refusant', hidden: true }),
      'focus',
    ).mockImplementation(() => undefined);

    rerender(
      <Modal open onClose={vi.fn()} title={TITLE}>
        <input aria-label="Champ refusant" />
        <input aria-label="Champ suivant" />
      </Modal>,
    );

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Champ suivant' }));
  });

  it('sans champ utilisable, place le focus initial sur le premier élément focusable', () => {
    render(
      <Modal open onClose={vi.fn()} title={TITLE}>
        <fieldset disabled>
          <input aria-label="Champ verrouillé" />
        </fieldset>
      </Modal>,
    );

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fermer' }));
  });

  it('variante confirm primary : place le focus initial sur l’action', () => {
    render(<Modal {...confirmProps()} />);

    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Supprimer la collection' }),
    );
  });

  it('variante danger : place le focus initial sur « Annuler », jamais sur l’action', () => {
    render(<Modal {...confirmProps({ tone: 'danger' })} />);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Annuler' }));
    expect(document.activeElement).not.toBe(
      screen.getByRole('button', { name: 'Supprimer la collection' }),
    );
  });

  it('rend le focus au déclencheur à la fermeture', () => {
    render(<ControlledModal />);
    const trigger = openFromTrigger();
    expect(document.activeElement).not.toBe(trigger);

    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));

    expect(getDialog().open).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('ne rend pas le focus à un déclencheur retiré du document', () => {
    function RemovableTrigger({ open, showTrigger }: { open: boolean; showTrigger: boolean }) {
      return (
        <>
          {showTrigger && <button type="button">Ouvrir</button>}
          <Modal open={open} onClose={vi.fn()} title={TITLE} />
        </>
      );
    }
    const { rerender } = render(<RemovableTrigger open={false} showTrigger />);
    const trigger = screen.getByRole('button', { name: 'Ouvrir' });
    act(() => trigger.focus());
    rerender(<RemovableTrigger open showTrigger />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fermer' }));

    rerender(<RemovableTrigger open showTrigger={false} />);
    expect(trigger.isConnected).toBe(false);
    const focus = vi.spyOn(trigger, 'focus');
    rerender(<RemovableTrigger open={false} showTrigger={false} />);

    expect(getDialog().open).toBe(false);
    expect(focus).not.toHaveBeenCalled();
  });

  it('ne reprend pas le focus pris par un autre champ pendant la sortie', async () => {
    const { rerender } = render(<ModalWithOtherField open={false} />);
    act(() => screen.getByRole('button', { name: 'Ouvrir' }).focus());
    rerender(<ModalWithOtherField open />);
    const exit = holdExitAnimation(getDialog());

    rerender(<ModalWithOtherField open={false} />);
    const otherField = screen.getByRole('textbox', { name: 'Autre champ' });
    act(() => otherField.focus());
    await exit.finish();

    expect(getDialog().open).toBe(false);
    expect(document.activeElement).toBe(otherField);
  });

  it('démonté pendant la sortie : la fermeture différée est annulée et le focus reste où il est', async () => {
    const { rerender } = render(<ModalWithOtherField open={false} />);
    const trigger = screen.getByRole('button', { name: 'Ouvrir' });
    act(() => trigger.focus());
    rerender(<ModalWithOtherField open />);
    const dialog = getDialog();
    const exit = holdExitAnimation(dialog);
    const close = vi.spyOn(dialog, 'close');

    rerender(<ModalWithOtherField open={false} />);
    rerender(<ModalWithOtherField open={false} mounted={false} />);
    const otherField = screen.getByRole('textbox', { name: 'Autre champ' });
    act(() => otherField.focus());
    await exit.finish();

    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(otherField);
  });
});

describe('Modal : fermetures', () => {
  it('Échap : annule la fermeture du navigateur et demande la fermeture au parent', () => {
    render(<ControlledModal />);
    const trigger = openFromTrigger();

    expect(pressEscape()).toBe(true);

    expect(getDialog().open).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('clic sur le fond : ferme le Modal', () => {
    render(<ControlledModal />);
    openFromTrigger();

    clickBackdrop();

    expect(getDialog().open).toBe(false);
  });

  it('clic dans la boîte : ne ferme pas le Modal', () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} title={TITLE}>
        <p>Contenu</p>
      </Modal>,
    );

    fireEvent.pointerDown(screen.getByText('Contenu'));
    fireEvent.click(screen.getByText('Contenu'));

    expect(onClose).not.toHaveBeenCalled();
  });

  it('sélection commencée dans la boîte et relâchée sur le fond : ne ferme pas le Modal', () => {
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title={TITLE} />);

    fireEvent.pointerDown(screen.getByText(TITLE));
    fireEvent.click(getDialog());

    expect(onClose).not.toHaveBeenCalled();
  });

  it('bouton fermer : icône nommée « Fermer », ferme le Modal', () => {
    render(<ControlledModal />);
    openFromTrigger();
    const closeButton = screen.getByRole('button', { name: 'Fermer' });

    expect(closeButton.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(closeButton);

    expect(getDialog().open).toBe(false);
  });

  it('variante confirm : « Annuler » demande la fermeture', () => {
    const props = confirmProps();
    render(<Modal {...props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));

    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('dismissible à false : Échap, fond et bouton fermer sans effet', () => {
    render(<ControlledModal dismissible={false} />);
    openFromTrigger();
    const closeButton = screen.getByRole('button', { name: 'Fermer' });

    expect(pressEscape()).toBe(true);
    clickBackdrop();
    fireEvent.click(closeButton);

    expect(getDialog().open).toBe(true);
    expect(closeButton.getAttribute('aria-disabled')).toBe('true');
    expect((closeButton as HTMLButtonElement).disabled).toBe(false);
  });

  it('dismissible à false : « Annuler » désactivé, onClose jamais appelé', () => {
    const props = confirmProps({ dismissible: false });
    render(<Modal {...props} />);
    const cancel = screen.getByRole('button', { name: 'Annuler' }) as HTMLButtonElement;

    fireEvent.click(cancel);
    pressEscape();
    clickBackdrop();

    expect(cancel.disabled).toBe(true);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('fermé par le navigateur, parent qui ne ferme pas : reste ouvert et la page reste bloquée', () => {
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title={TITLE} />);

    act(() => {
      getDialog().removeAttribute('open');
      getDialog().dispatchEvent(new Event('close'));
    });

    expect(onClose).toHaveBeenCalledOnce();
    expect(getDialog().open).toBe(true);
    expect(root.style.overflow).toBe('hidden');
  });

  it('fermé par le navigateur sans cancel annulable : demande la fermeture au parent', () => {
    render(<ControlledModal />);
    const trigger = openFromTrigger();

    act(() => {
      getDialog().removeAttribute('open');
      getDialog().dispatchEvent(new Event('close'));
    });

    expect(getDialog().open).toBe(false);
    expect(root.style.overflow).toBe('');
    expect(document.activeElement).toBe(trigger);
  });

  it('fermé par le navigateur alors que la fermeture est bloquée : se rouvre', () => {
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title={TITLE} dismissible={false} />);

    expect(pressEscape(false)).toBe(false);
    act(() => {
      getDialog().removeAttribute('open');
      getDialog().dispatchEvent(new Event('close'));
    });

    expect(getDialog().open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fermer' }));
  });

  it('ignore l’événement close émis après sa propre fermeture', async () => {
    const onClose = vi.fn();
    const { rerender } = render(<Modal open onClose={onClose} title={TITLE} />);

    rerender(<Modal open={false} onClose={onClose} title={TITLE} />);
    await act(() => new Promise((resolve) => setTimeout(resolve)));

    expect(getDialog().open).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Modal : StrictMode', () => {
  it('double passage des effets à l’ouverture : ne ferme pas, un seul verrou, focus initial conservé', async () => {
    // Animation d'entrée en cours : le nettoyage simulé de l'effet d'ouverture programme une
    // fermeture différée. Le nettoyage simulé de l'effet de démontage l'annule et lève le verrou ;
    // le second passage de l'effet d'ouverture l'annulerait aussi, puis reprend un seul verrou.
    const animation = holdExitAnimation(HTMLDialogElement.prototype);
    onTestFinished(() => animation.stop());
    const close = vi.spyOn(HTMLDialogElement.prototype, 'close');
    const { unmount } = render(
      <StrictMode>
        <Modal open onClose={vi.fn()} title={TITLE}>
          <input aria-label="Nom de la collection" />
        </Modal>
      </StrictMode>,
    );
    const field = screen.getByRole('textbox', { name: 'Nom de la collection' });

    await animation.finish();

    expect(close).not.toHaveBeenCalled();
    expect(getDialog().open).toBe(true);
    expect(document.activeElement).toBe(field);
    expect(root.style.overflow).toBe('hidden');

    unmount();
    expect(root.style.overflow).toBe('');
  });

  it('sans animation : place le focus initial et reste ouvert après le double passage des effets', async () => {
    const onClose = vi.fn();
    render(
      <StrictMode>
        <Modal open onClose={onClose} title={TITLE}>
          <input aria-label="Nom de la collection" />
        </Modal>
      </StrictMode>,
    );
    // Laisse passer l'événement close émis par la fermeture du nettoyage simulé.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(getDialog().open).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Nom de la collection' }),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('rend le focus au déclencheur d’un Modal monté à l’ouverture', () => {
    function ModalMountedOnOpen() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Ouvrir
          </button>
          {open && <Modal open onClose={() => setOpen(false)} title={TITLE} />}
        </>
      );
    }
    render(
      <StrictMode>
        <ModalMountedOnOpen />
      </StrictMode>,
    );
    const trigger = openFromTrigger();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fermer' }));

    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));

    expect(document.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('lève son verrou une seule fois : un autre Modal ouvert garde la page bloquée', () => {
    function TwoModals({ firstOpen }: { firstOpen: boolean }) {
      return (
        <>
          <Modal open={firstOpen} onClose={vi.fn()} title="Premier" />
          <ControlledModal />
        </>
      );
    }
    const { rerender } = render(
      <StrictMode>
        <TwoModals firstOpen />
      </StrictMode>,
    );
    expect(root.style.overflow).toBe('hidden');

    openFromTrigger();
    const renameDialog = screen.getByRole('dialog', { name: TITLE });
    fireEvent.click(within(renameDialog).getByRole('button', { name: 'Fermer' }));
    expect(renameDialog.hasAttribute('open')).toBe(false);
    expect(root.style.overflow).toBe('hidden');

    rerender(
      <StrictMode>
        <TwoModals firstOpen={false} />
      </StrictMode>,
    );
    expect(root.style.overflow).toBe('');
  });
});

describe('Modal : défilement de la page', () => {
  it('bloque le défilement à l’ouverture et rétablit la valeur d’origine à la fermeture', () => {
    root.style.overflow = 'auto';
    const { rerender } = render(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    expect(root.style.overflow).toBe('auto');

    rerender(<Modal open onClose={vi.fn()} title={TITLE} />);
    expect(root.style.overflow).toBe('hidden');

    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    expect(root.style.overflow).toBe('auto');
  });

  it('rétablit le défilement quand il est démonté ouvert', () => {
    const { unmount } = render(<Modal open onClose={vi.fn()} title={TITLE} />);
    expect(root.style.overflow).toBe('hidden');

    unmount();

    expect(root.style.overflow).toBe('');
  });

  it('garde la page bloquée pendant l’animation de sortie, et la débloque après close()', async () => {
    const { rerender } = render(<Modal open onClose={vi.fn()} title={TITLE} />);
    const exit = holdExitAnimation(getDialog());

    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    expect(getDialog().open).toBe(true);
    expect(root.style.overflow).toBe('hidden');

    await exit.finish();
    expect(getDialog().open).toBe(false);
    expect(root.style.overflow).toBe('');
  });

  it('démonté pendant l’animation de sortie : débloque la page tout de suite', () => {
    const { rerender, unmount } = render(<Modal open onClose={vi.fn()} title={TITLE} />);
    holdExitAnimation(getDialog());
    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    expect(root.style.overflow).toBe('hidden');

    unmount();

    expect(root.style.overflow).toBe('');
  });

  it('rouvert pendant sa sortie : ne prend pas un second verrou', async () => {
    const { rerender } = render(<Modal open onClose={vi.fn()} title={TITLE} />);
    const exit = holdExitAnimation(getDialog());
    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    rerender(<Modal open onClose={vi.fn()} title={TITLE} />);
    expect(root.style.overflow).toBe('hidden');
    exit.stop();

    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    await exit.finish();

    expect(getDialog().open).toBe(false);
    expect(root.style.overflow).toBe('');
    // Compteur de verrous revenu à zéro : un nouveau Modal bloque de nouveau la page.
    rerender(<Modal open onClose={vi.fn()} title="Autre" />);
    expect(root.style.overflow).toBe('hidden');
  });

  it('deux Modals ouverts l’un après l’autre ne laissent pas la page bloquée', () => {
    function Sequence({ step }: { step: 'first' | 'second' | 'none' }) {
      return (
        <>
          <Modal open={step === 'first'} onClose={vi.fn()} title="Premier" />
          <Modal open={step === 'second'} onClose={vi.fn()} title="Second" />
        </>
      );
    }
    const { rerender } = render(<Sequence step="first" />);
    expect(root.style.overflow).toBe('hidden');

    rerender(<Sequence step="second" />);
    expect(root.style.overflow).toBe('hidden');

    rerender(<Sequence step="none" />);
    expect(root.style.overflow).toBe('');
  });

  it('deux Modals superposés : la page reste bloquée jusqu’à la fermeture du dernier', () => {
    function Stack({ first, second }: { first: boolean; second: boolean }) {
      return (
        <>
          <Modal open={first} onClose={vi.fn()} title="Premier" />
          <Modal open={second} onClose={vi.fn()} title="Second" />
        </>
      );
    }
    const { rerender } = render(<Stack first second={false} />);
    rerender(<Stack first second />);

    rerender(<Stack first={false} second />);
    expect(root.style.overflow).toBe('hidden');

    rerender(<Stack first={false} second={false} />);
    expect(root.style.overflow).toBe('');
  });

  it('compense la largeur de la barre de défilement, puis rétablit le padding d’origine', () => {
    vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(window.innerWidth - 15);
    root.style.paddingRight = '4px';
    const { rerender } = render(<Modal open onClose={vi.fn()} title={TITLE} />);

    expect(root.style.paddingRight).toBe('19px');

    rerender(<Modal open={false} onClose={vi.fn()} title={TITLE} />);
    expect(root.style.paddingRight).toBe('4px');
  });

  it('sans barre de défilement, ne touche pas au padding', () => {
    render(<Modal open onClose={vi.fn()} title={TITLE} />);

    expect(root.style.overflow).toBe('hidden');
    expect(root.style.paddingRight).toBe('');
  });
});
