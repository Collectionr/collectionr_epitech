import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { SignupIdentityStep } from './SignupIdentityStep';
import type { SignupIdentityStepProps } from './SignupIdentityStep';

function renderStep(props: Partial<SignupIdentityStepProps> = {}) {
  const onSubmit = props.onSubmit ?? vi.fn();
  const view = render(<SignupIdentityStep loginHref="/connexion" {...props} onSubmit={onSubmit} />);
  return { ...view, onSubmit };
}

function usernameInput(): HTMLInputElement {
  return screen.getByLabelText(/Pseudo/);
}

function emailInput(): HTMLInputElement {
  return screen.getByLabelText(/Adresse e-mail/);
}

function continueButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'Continuer' });
}

function form(): HTMLFormElement {
  const element = continueButton().form;
  if (!element) {
    throw new Error('Bouton hors formulaire');
  }
  return element;
}

function type(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

describe('SignupIdentityStep', () => {
  describe('contenu', () => {
    it('affiche le titre, le lien de connexion, les deux champs et le bouton', () => {
      renderStep();

      expect(screen.getByRole('heading', { level: 1, name: 'Créer votre compte' })).toBeDefined();
      expect(screen.getByRole('link', { name: 'Connexion' }).getAttribute('href')).toBe(
        '/connexion',
      );
      expect(screen.getByText(/Déjà inscrit/)).toBeDefined();
      expect(usernameInput().type).toBe('text');
      expect(emailInput().type).toBe('email');
      expect(continueButton().className).toContain('w-full');
    });

    it('n’affiche ni prénom ni nom, que le back ne stocke pas', () => {
      renderStep();

      expect(screen.queryByLabelText(/Prénom/)).toBeNull();
      expect(screen.queryByLabelText(/^Nom/)).toBeNull();
    });

    it('situe l’étape 1 sur 2 dans le Stepper', () => {
      renderStep();

      expect(screen.getByText('Étape 1 sur 2')).toBeDefined();
      const current = screen.getByRole('listitem', { current: 'step' });
      expect(current.textContent).toBe('Identité');
    });

    it('déclare l’autocomplétion attendue par les gestionnaires de mots de passe', () => {
      renderStep();

      expect(usernameInput().getAttribute('autocomplete')).toBe('username');
      expect(usernameInput().name).toBe('username');
      expect(emailInput().getAttribute('autocomplete')).toBe('email');
      expect(emailInput().name).toBe('email');
    });

    it('coupe la validation native du navigateur', () => {
      renderStep();

      expect(form().noValidate).toBe(true);
    });

    it('n’affiche ni séparateur ni connexion sociale sans section sociale', () => {
      renderStep();

      expect(screen.queryByText('ou')).toBeNull();
    });

    it('affiche la section sociale sous le séparateur « ou »', () => {
      renderStep({ socialSection: <p>Boutons de connexion sociale</p> });

      expect(screen.getByText('ou')).toBeDefined();
      expect(screen.getByText('Boutons de connexion sociale')).toBeDefined();
    });

    it('relie la référence reçue au titre, focalisable par programme seulement', () => {
      const titleRef = createRef<HTMLElement>();
      renderStep({ titleRef });
      const heading = screen.getByRole('heading', { level: 1 });

      expect(titleRef.current).toBe(heading);
      expect(heading.getAttribute('tabindex')).toBe('-1');
    });

    it('laisse le titre hors focus sans référence', () => {
      renderStep();

      expect(screen.getByRole('heading', { level: 1 }).getAttribute('tabindex')).toBeNull();
    });
  });

  describe('valeurs initiales', () => {
    it('retrouve la saisie au retour depuis l’étape 2', () => {
      renderStep({ initialValues: { username: 'Sacha', email: 'ash@exemple.fr' } });

      expect(usernameInput().value).toBe('Sacha');
      expect(emailInput().value).toBe('ash@exemple.fr');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('affiche l’erreur du back sur le pseudo et y place le focus', () => {
      renderStep({
        initialValues: { username: 'Sacha', email: 'ash@exemple.fr' },
        initialErrors: { username: 'Ce pseudo est déjà pris.' },
      });

      expect(screen.getByText('Ce pseudo est déjà pris.')).toBeDefined();
      expect(usernameInput().getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(usernameInput());
    });

    it('affiche l’erreur du back sur l’e-mail et y place le focus', () => {
      renderStep({
        initialValues: { username: 'Sacha', email: 'ash@exemple.fr' },
        initialErrors: { email: 'Cette adresse e-mail est déjà utilisée.' },
      });

      expect(screen.getByText('Cette adresse e-mail est déjà utilisée.')).toBeDefined();
      expect(document.activeElement).toBe(emailInput());
    });

    it('efface l’erreur du back dès que le champ est modifié', () => {
      renderStep({
        initialValues: { username: 'Sacha', email: 'ash@exemple.fr' },
        initialErrors: { username: 'Ce pseudo est déjà pris.' },
      });

      type(usernameInput(), 'Sacha25');

      expect(screen.queryByText('Ce pseudo est déjà pris.')).toBeNull();
      expect(usernameInput().getAttribute('aria-invalid')).toBeNull();
    });

    describe.each([
      {
        field: 'le pseudo',
        input: usernameInput,
        initialErrors: { username: 'Ce pseudo est déjà pris.' },
        message: 'Ce pseudo est déjà pris.',
        refused: 'Sacha',
        changed: 'Sacha25',
      },
      {
        field: 'l’e-mail',
        input: emailInput,
        initialErrors: { email: 'Cette adresse e-mail est déjà utilisée.' },
        message: 'Cette adresse e-mail est déjà utilisée.',
        refused: 'ash@exemple.fr',
        changed: 'sacha@exemple.fr',
      },
    ])('erreur du back sur $field', ({ input, initialErrors, message, refused, changed }) => {
      const initialValues = { username: 'Sacha', email: 'ash@exemple.fr' };

      it('la garde à la sortie du champ tant que la valeur refusée n’a pas changé', () => {
        renderStep({ initialValues, initialErrors });

        fireEvent.blur(input());

        expect(screen.getByText(message)).toBeDefined();
        expect(input().getAttribute('aria-invalid')).toBe('true');
      });

      it('la garde à l’envoi et n’envoie pas la valeur refusée', () => {
        const { onSubmit } = renderStep({ initialValues, initialErrors });

        fireEvent.blur(input());
        fireEvent.click(continueButton());

        expect(onSubmit).not.toHaveBeenCalled();
        expect(screen.getByText(message)).toBeDefined();
        expect(document.activeElement).toBe(input());
      });

      it('la garde quand la valeur refusée revient avec des espaces en bordure', () => {
        renderStep({ initialValues, initialErrors });

        type(input(), ` ${refused} `);
        fireEvent.blur(input());

        expect(screen.getByText(message)).toBeDefined();
      });

      it('revalide le format seul dès que la valeur change, puis retrouve l’erreur si elle revient', () => {
        const { onSubmit } = renderStep({ initialValues, initialErrors });

        type(input(), changed);
        fireEvent.blur(input());

        expect(screen.queryByText(message)).toBeNull();
        expect(input().getAttribute('aria-invalid')).toBeNull();

        type(input(), refused);
        fireEvent.blur(input());

        expect(screen.getByText(message)).toBeDefined();

        type(input(), changed);
        fireEvent.click(continueButton());

        expect(onSubmit).toHaveBeenCalledTimes(1);
      });
    });

    it('ne place pas le focus sur un champ sans erreur reçue', () => {
      renderStep({ initialValues: { username: 'Sacha', email: 'ash@exemple.fr' } });

      expect(document.activeElement).toBe(document.body);
    });
  });

  describe('validation', () => {
    it('valide chaque champ à sa sortie', () => {
      renderStep();

      fireEvent.blur(usernameInput());
      fireEvent.blur(emailInput());

      expect(screen.getByText('Saisissez un pseudo.')).toBeDefined();
      expect(screen.getByText('Saisissez votre adresse e-mail.')).toBeDefined();
      expect(usernameInput().getAttribute('aria-invalid')).toBe('true');
    });

    it('refuse un pseudo trop court et une adresse mal formée à la sortie des champs', () => {
      renderStep();

      type(usernameInput(), 'As');
      fireEvent.blur(usernameInput());
      type(emailInput(), 'ash');
      fireEvent.blur(emailInput());

      expect(
        screen.getByText('Votre pseudo doit contenir entre 3 et 32 caractères.'),
      ).toBeDefined();
      expect(
        screen.getByText('Saisissez une adresse e-mail valide, par exemple nom@exemple.fr.'),
      ).toBeDefined();
    });

    it('efface le message dès que le champ en erreur est corrigé', () => {
      renderStep();
      fireEvent.blur(usernameInput());
      fireEvent.blur(emailInput());

      type(usernameInput(), 'Sacha');
      type(emailInput(), 'ash@exemple.fr');

      expect(screen.queryByText('Saisissez un pseudo.')).toBeNull();
      expect(screen.queryByText('Saisissez votre adresse e-mail.')).toBeNull();
      expect(usernameInput().getAttribute('aria-invalid')).toBeNull();
      expect(emailInput().getAttribute('aria-invalid')).toBeNull();
    });
  });

  describe('envoi', () => {
    it('remonte le pseudo et l’e-mail sans espaces en bordure', () => {
      const { onSubmit } = renderStep();

      type(usernameInput(), '  Sacha ');
      type(emailInput(), ' ash@exemple.fr  ');
      fireEvent.click(continueButton());

      expect(onSubmit).toHaveBeenCalledWith({ username: 'Sacha', email: 'ash@exemple.fr' });
    });

    it('s’envoie avec Entrée : bouton de type submit dans le formulaire', () => {
      const { onSubmit } = renderStep();
      type(usernameInput(), 'Sacha');
      type(emailInput(), 'ash@exemple.fr');

      // jsdom ne simule pas l'envoi implicite par Entrée : il repose sur le bouton `submit`
      // du formulaire, vérifié ici, puis sur l'évènement `submit` déclenché par le navigateur.
      expect(continueButton().type).toBe('submit');
      fireEvent.submit(form());

      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('place le focus sur le premier champ invalide sans envoyer', () => {
      const { onSubmit } = renderStep();

      fireEvent.click(continueButton());

      expect(onSubmit).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(usernameInput());
      expect(screen.getByText('Saisissez un pseudo.')).toBeDefined();
      expect(screen.getByText('Saisissez votre adresse e-mail.')).toBeDefined();
    });

    it('place le focus sur l’e-mail quand seul lui est invalide', () => {
      const { onSubmit } = renderStep();
      type(usernameInput(), 'Sacha');

      fireEvent.click(continueButton());

      expect(onSubmit).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(emailInput());
    });

    it('ne désactive jamais le bouton', () => {
      renderStep();
      expect(continueButton().disabled).toBe(false);

      fireEvent.click(continueButton());

      expect(continueButton().disabled).toBe(false);
    });
  });
});
