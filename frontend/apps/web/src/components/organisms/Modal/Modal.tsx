import { useEffect, useEffectEvent, useId, useRef } from 'react';
import type { MouseEvent, PointerEvent, ReactNode, RefObject, SyntheticEvent } from 'react';

import { Button, Icon, Text } from '@/components/atoms';

import { lockScroll } from './scrollLock';

/** Largeurs maximales du Modal, issues des tokens `sizing['modal-sm']` et `sizing['modal-md']`. */
export type ModalSize = 'sm' | 'md';

/** Action de la variante confirm : danger est réservé aux actions destructrices irréversibles. */
export type ModalConfirmTone = 'primary' | 'danger';

/** Propriétés communes aux deux variantes. */
interface ModalBaseProps {
  /** Ouvre (`showModal()`) ou ferme (`close()`) le Modal : le composant est contrôlé. */
  open: boolean;
  /**
   * Demande de fermeture (Échap, bouton fermer, clic sur le fond, « Annuler ») : le parent passe
   * `open` à false. Jamais appelé quand `dismissible` vaut false.
   */
  onClose: () => void;
  /** Titre du Modal, relié au dialog par `aria-labelledby`. */
  title: string;
  /** Largeur maximale ; sm par défaut. Sous cette largeur, le Modal suit la fenêtre. */
  size?: ModalSize;
  /**
   * À false pendant une soumission : Échap, le bouton fermer, le clic sur le fond et « Annuler »
   * restent sans effet. true par défaut.
   */
  dismissible?: boolean;
}

/** Variante par défaut : contenu et actions fournis par l'appelant. */
interface ModalDefaultProps extends ModalBaseProps {
  /** Variante par défaut. */
  variant?: 'default';
  /** Texte sous le titre, relié au dialog par `aria-describedby`. */
  description?: string;
  /** Contenu (formulaire court…). Le focus initial va à son premier champ. */
  children?: ReactNode;
  /** Actions, alignées à droite sous le contenu (Button). */
  actions?: ReactNode;
}

/** Le libellé de chargement de l'action est obligatoire dès qu'elle peut charger, comme Button. */
type ModalConfirmLoadingProps =
  | { confirmLoading?: undefined; confirmLoadingLabel?: undefined }
  | {
      /** Action en cours : libellé de chargement, sans spinner ; passer aussi `dismissible={false}`. */
      confirmLoading: boolean;
      /** Libellé de chargement de l'action (« Suppression… »), voir Button. */
      confirmLoadingLabel: string;
    };

/** Variante confirm : un message, « Annuler » et une action. */
type ModalConfirmProps = ModalBaseProps & {
  /** Variante de confirmation, annoncée comme `alertdialog`. */
  variant: 'confirm';
  /** Message de confirmation, relié au dialog par `aria-describedby`. */
  message: string;
  /** Libellé de l'action (« Supprimer la collection »). */
  confirmLabel: string;
  /** Appelé au clic sur l'action ; le parent ferme le Modal une fois l'action faite. */
  onConfirm: () => void;
  /**
   * Style de l'action ; primary par défaut. En primary, le focus initial va à l'action ;
   * en danger, il va à « Annuler », jamais à l'action destructrice.
   */
  tone?: ModalConfirmTone;
  /** Pas de contenu libre : le message suffit. */
  children?: never;
  /** Pas d'actions libres : « Annuler » et l'action sont rendues par le Modal. */
  actions?: never;
} & ModalConfirmLoadingProps;

/** Propriétés de Modal. */
export type ModalProps = ModalDefaultProps | ModalConfirmProps;

/**
 * Le `<dialog>` n'a pas de padding : un clic dont la cible est le dialog lui-même vient donc du
 * fond, jamais de la boîte. Sa largeur suit la fenêtre moins `space-16` de chaque côté, jusqu'au
 * token de taille. Pas d'ombre sur fond sombre, ni d'arrondi.
 */
const DIALOG_CLASSES =
  'w-[calc(100%-theme(spacing.space-32))] rounded-none border border-lisere bg-ecrin-elevated p-0 text-archive backdrop:bg-ecrin/scrim';

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'max-w-modal-sm',
  md: 'max-w-modal-md',
};

/**
 * Entrée : fondu et montée de space-8 en `snap`, fond en fondu. Sortie : fondu en `instant`, gardé
 * jusqu'à `close()`. Les durées sont nulles sous `prefers-reduced-motion` (variables des tokens).
 */
const ENTER_CLASSES = 'animate-modal-in backdrop:animate-fade-in';
const EXIT_CLASSES = 'animate-fade-out backdrop:animate-fade-out';

const PANEL_CLASSES = 'flex flex-col gap-space-24 p-space-24';
const HEADER_CLASSES = 'flex items-start justify-between gap-space-16';
const HEADING_CLASSES = 'flex flex-col gap-space-8';
const ACTIONS_CLASSES = 'flex flex-wrap justify-end gap-space-8';

/** Bouton icône carré, à la hauteur de contrôle ; le focus visible reste la règle globale. */
const CLOSE_BUTTON_CLASSES =
  'inline-flex h-control min-w-control shrink-0 items-center justify-center text-acier-texte transition-colors duration-instant';
const CLOSE_BUTTON_ENABLED_CLASSES = 'hover:text-archive';
const CLOSE_BUTTON_DISABLED_CLASSES = 'opacity-disabled';

const FIELD_SELECTOR = 'input:not([type="hidden"]), select, textarea';
const FOCUSABLE_SELECTOR = [
  'button',
  'a[href]',
  FIELD_SELECTOR,
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Élément utilisable : ni désactivé (`:disabled` couvre aussi un `<fieldset disabled>`), ni
 * masqué par `hidden`, ni dans un élément inerte. Un élément masqué par le CSS refuse le focus :
 * `focusFirstUsable` passe alors au suivant.
 */
function isUsable(element: HTMLElement): boolean {
  return !element.matches(':disabled') && element.closest('[hidden], [inert]') === null;
}

/**
 * Place le focus sur le premier élément utilisable qui l'accepte, en essayant les candidats un par
 * un. Rend `false` si aucun ne l'a pris.
 */
function focusFirstUsable(candidates: Iterable<HTMLElement>): boolean {
  for (const element of candidates) {
    if (isUsable(element)) {
      element.focus();
      if (document.activeElement === element) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Ferme le dialog à la fin de son animation de sortie, tout de suite s'il n'en a pas (mouvement
 * réduit, styles absents). Rend une fonction qui annule cette fermeture, si le Modal se rouvre ou
 * s'il est démonté.
 */
function closeAfterExit(dialog: HTMLDialogElement, onClosed: () => void): () => void {
  let cancelled = false;
  function finish() {
    if (cancelled) {
      return;
    }
    if (dialog.open) {
      dialog.close();
    }
    onClosed();
  }

  const animations = typeof dialog.getAnimations === 'function' ? dialog.getAnimations() : [];
  if (animations.length === 0) {
    finish();
  } else {
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(finish);
  }
  return () => {
    cancelled = true;
  };
}

/** Lève le verrou de défilement détenu par le Modal, une seule fois. */
function releaseScroll(releaseScrollRef: RefObject<(() => void) | undefined>) {
  const release = releaseScrollRef.current;
  releaseScrollRef.current = undefined;
  release?.();
}

/**
 * Rend le focus au déclencheur, s'il est encore dans le document et que le focus est libre :
 * sur `<body>` ou encore dans le dialog. Un focus pris ailleurs entre-temps est conservé.
 */
function restoreFocus(dialog: HTMLDialogElement, triggerRef: RefObject<HTMLElement | null>) {
  const trigger = triggerRef.current;
  triggerRef.current = null;
  const activeElement = document.activeElement;
  const isFocusFree =
    activeElement === null || activeElement === document.body || dialog.contains(activeElement);
  if (trigger?.isConnected && isFocusFree) {
    trigger.focus();
  }
}

/**
 * Fenêtre modale du design system, rendue par un `<dialog>` natif ouvert avec `showModal()` :
 * le navigateur piège le focus, rend le fond inerte et signale Échap (`cancel`).
 *
 * À l'ouverture, le Modal mémorise l'élément qui avait le focus, bloque le défilement de la page
 * et place le focus initial. Une fois le dialog fermé (après l'animation de sortie), il rétablit
 * le défilement et rend le focus à cet élément, s'il est encore dans le document et que personne
 * n'a pris le focus entre-temps. Démonté, il rétablit le défilement tout de suite. La fermeture
 * vient toujours du parent (`open`) : Échap, le bouton fermer et le clic sur le fond appellent
 * seulement `onClose`.
 */
export function Modal(props: ModalProps) {
  const { open, onClose, title, size = 'sm', dismissible = true } = props;
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const cancelPendingCloseRef = useRef<(() => void) | undefined>(undefined);
  const releaseScrollRef = useRef<(() => void) | undefined>(undefined);
  const pointerDownOnBackdropRef = useRef(false);

  const isConfirm = props.variant === 'confirm';
  const isDanger = props.variant === 'confirm' && props.tone === 'danger';
  const description = props.variant === 'confirm' ? props.message : props.description;

  /**
   * Confirm danger : « Annuler » ; confirm primary : l'action. Variante par défaut : premier champ
   * utilisable du contenu, sinon premier élément focusable utilisable du dialog.
   */
  function focusInitialElement() {
    if (isConfirm) {
      (isDanger ? cancelButtonRef.current : confirmButtonRef.current)?.focus();
      return;
    }
    const fields = contentRef.current?.querySelectorAll<HTMLElement>(FIELD_SELECTOR) ?? [];
    if (!focusFirstUsable(fields)) {
      focusFirstUsable(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []);
    }
  }

  const focusInitialElementOnOpen = useEffectEvent(focusInitialElement);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || dialog === null) {
      return undefined;
    }

    cancelPendingCloseRef.current?.();
    cancelPendingCloseRef.current = undefined;
    // Rouvert pendant sa sortie, le Modal a déjà le focus : on garde le déclencheur d'origine.
    const activeElement = document.activeElement;
    if (!(activeElement instanceof Node && dialog.contains(activeElement))) {
      triggerRef.current = activeElement instanceof HTMLElement ? activeElement : null;
    }

    // Rouvert pendant sa sortie, le Modal garde le verrou qu'il n'a pas encore levé.
    releaseScrollRef.current ??= lockScroll();
    if (!dialog.open) {
      dialog.showModal();
    }
    focusInitialElementOnOpen();

    return () => {
      cancelPendingCloseRef.current = closeAfterExit(dialog, () => {
        cancelPendingCloseRef.current = undefined;
        releaseScroll(releaseScrollRef);
        restoreFocus(dialog, triggerRef);
      });
    };
  }, [open]);

  // Démonté : la fermeture différée n'a plus lieu, et la page est débloquée tout de suite.
  useEffect(
    () => () => {
      cancelPendingCloseRef.current?.();
      cancelPendingCloseRef.current = undefined;
      releaseScroll(releaseScrollRef);
    },
    [],
  );

  function requestClose() {
    if (dismissible) {
      onClose();
    }
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    // Le navigateur fermerait le dialog seul : la fermeture passe par le parent, ou n'a pas lieu.
    event.preventDefault();
    requestClose();
  }

  /**
   * Fermeture par le navigateur sans `cancel` annulable : Chrome ferme le dialog au second Échap
   * sans interaction entre les deux. Le dialog reflète toujours `open` : il se rouvre, puis demande
   * la fermeture au parent si elle est permise. Le parent ferme alors normalement (animation,
   * défilement, focus) en passant `open` à false.
   */
  function handleNativeClose() {
    const dialog = dialogRef.current;
    if (!open || dialog === null || dialog.open) {
      return;
    }
    dialog.showModal();
    focusInitialElement();
    requestClose();
  }

  function handlePointerDown(event: PointerEvent<HTMLDialogElement>) {
    pointerDownOnBackdropRef.current = event.target === event.currentTarget;
  }

  /** Clic sur le fond : appui et relâchement sur le dialog, pas une sélection partie du contenu. */
  function handleClick(event: MouseEvent<HTMLDialogElement>) {
    const isBackdropClick =
      pointerDownOnBackdropRef.current && event.target === event.currentTarget;
    pointerDownOnBackdropRef.current = false;
    if (isBackdropClick) {
      requestClose();
    }
  }

  const dialogClassName = [
    DIALOG_CLASSES,
    SIZE_CLASSES[size],
    open ? ENTER_CLASSES : EXIT_CLASSES,
  ].join(' ');
  const closeButtonClassName = [
    CLOSE_BUTTON_CLASSES,
    dismissible ? CLOSE_BUTTON_ENABLED_CLASSES : CLOSE_BUTTON_DISABLED_CLASSES,
  ].join(' ');

  return (
    <dialog
      ref={dialogRef}
      role={isConfirm ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
      aria-describedby={description === undefined ? undefined : descriptionId}
      className={dialogClassName}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
    >
      <div className={PANEL_CLASSES}>
        <div className={HEADER_CLASSES}>
          <div className={HEADING_CLASSES}>
            <div id={titleId}>
              <Text variant="h2">{title}</Text>
            </div>
            {description !== undefined && (
              <div id={descriptionId}>
                <Text variant="body" color="acier-texte">
                  {description}
                </Text>
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label="Fermer"
            aria-disabled={dismissible ? undefined : true}
            className={closeButtonClassName}
            onClick={requestClose}
          >
            <Icon name="x" />
          </button>
        </div>
        {props.variant === 'confirm' ? (
          <div className={ACTIONS_CLASSES}>
            <Button
              ref={cancelButtonRef}
              variant="ghost"
              disabled={!dismissible}
              onClick={requestClose}
            >
              Annuler
            </Button>
            {props.confirmLoadingLabel === undefined ? (
              <Button
                ref={confirmButtonRef}
                variant={props.tone ?? 'primary'}
                onClick={props.onConfirm}
              >
                {props.confirmLabel}
              </Button>
            ) : (
              <Button
                ref={confirmButtonRef}
                variant={props.tone ?? 'primary'}
                loading={props.confirmLoading}
                loadingLabel={props.confirmLoadingLabel}
                onClick={props.onConfirm}
              >
                {props.confirmLabel}
              </Button>
            )}
          </div>
        ) : (
          <>
            {props.children !== undefined && <div ref={contentRef}>{props.children}</div>}
            {props.actions !== undefined && <div className={ACTIONS_CLASSES}>{props.actions}</div>}
          </>
        )}
      </div>
    </dialog>
  );
}
