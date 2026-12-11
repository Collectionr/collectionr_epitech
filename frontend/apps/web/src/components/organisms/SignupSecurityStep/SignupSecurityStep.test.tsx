import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { PASSWORD_STRENGTH_LABELS } from '@shared/validation';

import { SignupSecurityStep } from './SignupSecurityStep';
import type { SignupSecurityStepProps } from './SignupSecurityStep';

const VALID_VALUES = { password: 'pikachu25', confirmation: 'pikachu25', acceptedTerms: true };

const TERMS_HINT = 'Cochez la case des conditions pour créer votre compte.';

function renderStep(props: Partial<SignupSecurityStepProps> = {}) {
  const onSubmit = props.onSubmit ?? vi.fn();
  const onBack = props.onBack ?? vi.fn();
  const view = render(<SignupSecurityStep {...props} onSubmit={onSubmit} onBack={onBack} />);
  return { ...view, onSubmit, onBack };
}

function passwordInput(): HTMLInputElement {
  return screen.getByLabelText(/^Mot de passe/);
}

function confirmationInput(): HTMLInputElement {
  return screen.getByLabelText(/^Confirmation du mot de passe/);
}

function termsCheckbox(): HTMLInputElement {
  return screen.getByRole('checkbox', { name: /conditions générales d’utilisation/ });
}

/**
 * Sans le CSS de Tailwind, jsdom ne masque pas le libellé de chargement (`invisible`) : il entre
 * dans le nom accessible calculé ici, ce que le navigateur ne fait pas. D'où la recherche par début.
 */
function submitButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: /^Créer mon compte/ });
}

function backButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Précédent' });
}

function form(): HTMLFormElement {
  const element = submitButton().form;
  if (!element) {
    throw new Error('Bouton hors formulaire');
  }
  return element;
}

/**
 * Jauge et libellé de PasswordStrength sont masqués aux lecteurs d'écran (`aria-hidden`) : lus dans
 * le DOM, comme dans les tests de PasswordStrength. La jauge porte son niveau en `aria-valuenow`
 * (tiers remplis, de 0 à 3).
 */
function strengthGauge(container: HTMLElement): HTMLElement {
  const gauge = container.querySelector<HTMLElement>('[role="progressbar"]');
  if (!gauge) {
    throw new Error('Jauge de robustesse non rendue');
  }
  return gauge;
}

/**
 * Les trois libellés sont toujours rendus, seul le niveau courant sans la classe `invisible`.
 * Recherche par libellé : les couches du Button suivent le même principe de grille.
 */
function visibleStrengthLabels(): string[] {
  return Object.values(PASSWORD_STRENGTH_LABELS).filter(
    (label) => screen.getByText(label).closest('.invisible') === null,
  );
}

function type(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

function fillValid() {
  type(passwordInput(), 'pikachu25');
  type(confirmationInput(), 'pikachu25');
  fireEvent.click(termsCheckbox());
}

describe('SignupSecurityStep', () => {
  describe('contenu', () => {
    it('garde le titre de l’étape 1 et situe l’étape 2 sur 2 dans le Stepper', () => {
      renderStep();

      expect(screen.getByRole('heading', { level: 1, name: 'Créer votre compte' })).toBeDefined();
      expect(screen.getByText('Étape 2 sur 2')).toBeDefined();
      expect(screen.getByRole('listitem', { current: 'step' }).textContent).toBe('Sécurité');
    });

    it('affiche les deux mots de passe, la case CGU décochée et les deux boutons', () => {
      renderStep();

      expect(passwordInput().type).toBe('password');
      expect(confirmationInput().type).toBe('password');
      expect(termsCheckbox().checked).toBe(false);
      expect(termsCheckbox().required).toBe(true);
      expect(submitButton().type).toBe('submit');
      expect(backButton().type).toBe('button');
    });

    it('déclare un nouveau mot de passe aux gestionnaires de mots de passe', () => {
      renderStep();

      expect(passwordInput().getAttribute('autocomplete')).toBe('new-password');
      expect(passwordInput().name).toBe('password');
      expect(confirmationInput().getAttribute('autocomplete')).toBe('new-password');
    });

    it('coupe la validation native du navigateur', () => {
      renderStep();

      expect(form().noValidate).toBe(true);
    });

    it('annonce la robustesse du mot de passe aux lecteurs d’écran à chaque frappe', () => {
      renderStep();
      expect(screen.queryByText(/^Robustesse du mot de passe/)).toBeNull();

      type(passwordInput(), 'pika');
      expect(screen.getByText('Robustesse du mot de passe : Faible')).toBeDefined();

      type(passwordInput(), 'pikachu25');
      expect(screen.getByText('Robustesse du mot de passe : Correct')).toBeDefined();
    });

    it('affiche la jauge et le libellé de robustesse à chaque frappe', () => {
      const { container } = renderStep();
      expect(strengthGauge(container).getAttribute('aria-valuenow')).toBe('0');
      expect(visibleStrengthLabels()).toEqual([]);

      type(passwordInput(), 'pika');
      expect(strengthGauge(container).getAttribute('aria-valuenow')).toBe('1');
      expect(visibleStrengthLabels()).toEqual(['Faible']);

      type(passwordInput(), 'pikachu25');
      expect(strengthGauge(container).getAttribute('aria-valuenow')).toBe('2');
      expect(visibleStrengthLabels()).toEqual(['Correct']);

      type(passwordInput(), 'Pikachu-2026');
      expect(strengthGauge(container).getAttribute('aria-valuenow')).toBe('3');
      expect(visibleStrengthLabels()).toEqual(['Solide']);
    });

    it('relie la référence reçue au titre, focalisable par programme seulement', () => {
      const titleRef = createRef<HTMLElement>();
      renderStep({ titleRef });
      const heading = screen.getByRole('heading', { level: 1 });

      expect(titleRef.current).toBe(heading);
      expect(heading.getAttribute('tabindex')).toBe('-1');
    });

    it('retrouve la saisie reçue', () => {
      renderStep({ initialValues: VALID_VALUES });

      expect(passwordInput().value).toBe('pikachu25');
      expect(confirmationInput().value).toBe('pikachu25');
      expect(termsCheckbox().checked).toBe(true);
    });
  });

  describe('validation', () => {
    it('valide les deux mots de passe à leur sortie', () => {
      renderStep();

      type(passwordInput(), 'pika');
      fireEvent.blur(passwordInput());
      fireEvent.blur(confirmationInput());

      expect(
        screen.getByText('Utilisez au moins 8 caractères, dont une lettre et un chiffre.'),
      ).toBeDefined();
      expect(screen.getByText('Confirmez votre mot de passe.')).toBeDefined();
      expect(passwordInput().getAttribute('aria-invalid')).toBe('true');
    });

    it('signale une confirmation différente à la sortie du champ', () => {
      renderStep();

      type(passwordInput(), 'pikachu25');
      type(confirmationInput(), 'pikachu26');
      fireEvent.blur(confirmationInput());

      expect(screen.getByText('Les mots de passe ne correspondent pas.')).toBeDefined();
    });

    it('efface le message dès que la confirmation est corrigée', () => {
      renderStep();
      type(passwordInput(), 'pikachu25');
      type(confirmationInput(), 'pikachu26');
      fireEvent.blur(confirmationInput());

      type(confirmationInput(), 'pikachu25');

      expect(screen.queryByText('Les mots de passe ne correspondent pas.')).toBeNull();
      expect(confirmationInput().getAttribute('aria-invalid')).toBeNull();
    });

    it('revalide la confirmation en erreur quand le mot de passe change', () => {
      renderStep();
      type(passwordInput(), 'pikachu25');
      type(confirmationInput(), 'pikachu26');
      fireEvent.blur(confirmationInput());

      type(passwordInput(), 'pikachu26');

      expect(screen.queryByText('Les mots de passe ne correspondent pas.')).toBeNull();
    });

    it('efface le message du mot de passe dès qu’il respecte la politique', () => {
      renderStep();
      type(passwordInput(), 'pika');
      fireEvent.blur(passwordInput());

      type(passwordInput(), 'pikachu25');

      expect(
        screen.queryByText('Utilisez au moins 8 caractères, dont une lettre et un chiffre.'),
      ).toBeNull();
    });
  });

  describe('envoi', () => {
    it('masque le libellé de chargement hors chargement', () => {
      renderStep();

      expect(screen.getByText('Création…').className).toContain('invisible');
    });

    it('envoie les mots de passe tels quels et la case cochée', () => {
      const { onSubmit } = renderStep();

      type(passwordInput(), ' pikachu25 ');
      type(confirmationInput(), ' pikachu25 ');
      fireEvent.click(termsCheckbox());
      fireEvent.click(submitButton());

      expect(onSubmit).toHaveBeenCalledWith({
        password: ' pikachu25 ',
        confirmation: ' pikachu25 ',
        acceptedTerms: true,
      });
    });

    it('s’envoie avec Entrée : bouton de type submit dans le formulaire', () => {
      const { onSubmit } = renderStep();
      fillValid();

      fireEvent.submit(form());

      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('place le focus sur le premier champ invalide sans envoyer', () => {
      const { onSubmit } = renderStep();
      fireEvent.click(termsCheckbox());

      fireEvent.click(submitButton());

      expect(onSubmit).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(passwordInput());
      expect(screen.getByText('Confirmez votre mot de passe.')).toBeDefined();
    });

    it('place le focus sur la confirmation quand elle ne correspond pas', () => {
      const { onSubmit } = renderStep();
      type(passwordInput(), 'pikachu25');
      type(confirmationInput(), 'pikachu26');
      fireEvent.click(termsCheckbox());

      fireEvent.click(submitButton());

      expect(onSubmit).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(confirmationInput());
      expect(screen.getByText('Les mots de passe ne correspondent pas.')).toBeDefined();
    });

    it('active le bouton quand la case est cochée et le désactive quand elle est décochée', () => {
      renderStep();
      expect(submitButton().disabled).toBe(true);

      fireEvent.click(termsCheckbox());
      expect(submitButton().disabled).toBe(false);

      fireEvent.click(termsCheckbox());
      expect(submitButton().disabled).toBe(true);
      expect(backButton().disabled).toBe(false);
    });

    it('explique sous le bouton pourquoi il est désactivé, tant que la case est décochée', () => {
      renderStep();
      const hint = screen.getByText(TERMS_HINT);
      const hintId = hint.parentElement?.id;

      expect(hintId).toBeTruthy();
      expect(submitButton().getAttribute('aria-describedby')).toBe(hintId);

      fireEvent.click(termsCheckbox());

      expect(screen.queryByText(TERMS_HINT)).toBeNull();
      expect(submitButton().getAttribute('aria-describedby')).toBeNull();
    });

    it('active le bouton et masque l’explication avec la case cochée au retour sur l’étape', () => {
      renderStep({ initialValues: VALID_VALUES });

      expect(submitButton().disabled).toBe(false);
      expect(screen.queryByText(TERMS_HINT)).toBeNull();
    });

    it('n’envoie rien sans la case, même si le formulaire est envoyé autrement que par le bouton', () => {
      const { onSubmit } = renderStep();
      type(passwordInput(), 'pikachu25');
      type(confirmationInput(), 'pikachu25');

      fireEvent.submit(form());

      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('passe le bouton en chargement, ignore un nouvel envoi et désactive le retour', () => {
      const { onSubmit, onBack } = renderStep({ submitting: true, initialValues: VALID_VALUES });

      fireEvent.submit(form());
      fireEvent.click(backButton());

      expect(submitButton().getAttribute('aria-busy')).toBe('true');
      // Le libellé de chargement est toujours rendu, masqué par `invisible` hors chargement.
      expect(screen.getByText('Création…').className).not.toContain('invisible');
      expect(submitButton().disabled).toBe(false);
      expect(backButton().disabled).toBe(true);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(onBack).not.toHaveBeenCalled();
    });
  });

  describe('retour à l’étape 1', () => {
    it('remonte la saisie en l’état, sans la valider', () => {
      const { onBack, onSubmit } = renderStep();
      type(passwordInput(), 'pika');
      fireEvent.click(termsCheckbox());

      fireEvent.click(backButton());

      expect(onBack).toHaveBeenCalledWith({
        password: 'pika',
        confirmation: '',
        acceptedTerms: true,
      });
      expect(onSubmit).not.toHaveBeenCalled();
      expect(screen.queryByText('Confirmez votre mot de passe.')).toBeNull();
    });
  });

  describe('échec de la création du compte', () => {
    it('vide les deux mots de passe, garde la case et place le focus sur le mot de passe', async () => {
      const onSubmit = vi.fn().mockRejectedValue(new Error('Création refusée'));
      renderStep({ onSubmit });
      fillValid();

      await act(async () => {
        fireEvent.click(submitButton());
      });

      await waitFor(() => expect(passwordInput().value).toBe(''));
      expect(confirmationInput().value).toBe('');
      expect(termsCheckbox().checked).toBe(true);
      expect(document.activeElement).toBe(passwordInput());
      expect(screen.queryByText('Confirmez votre mot de passe.')).toBeNull();
    });

    it('affiche le message d’échec reçu dans une alerte', () => {
      renderStep({ error: 'Le service est momentanément indisponible.' });

      expect(screen.getByRole('alert').textContent).toBe(
        'Le service est momentanément indisponible.',
      );
    });

    it('garde les champs intacts quand l’envoi réussit', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderStep({ onSubmit });
      fillValid();

      await act(async () => {
        fireEvent.click(submitButton());
      });

      expect(passwordInput().value).toBe('pikachu25');
    });
  });
});
