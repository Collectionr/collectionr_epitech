import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';

import { appRoutes } from '@/router/router';
import { createAuthHarness, TEST_USER } from '@shared/hooks/mocks/createAuthHarness';
import { ApiError } from '@shared/services';
import type { ApiRequestOptions } from '@shared/services';

type RegisterHandler = (options: ApiRequestOptions | undefined) => Promise<unknown>;

/**
 * Visiteur anonyme (aucun jeton) sur l'inscription, avec le back simulé de `/auth/register`.
 * `strict` rend la page sous `<StrictMode>`, qui joue deux fois chaque effet au montage.
 */
function renderSignupPage(
  register: RegisterHandler = async () => TEST_USER,
  { strict = false }: { strict?: boolean } = {},
) {
  const harness = createAuthHarness({ '/auth/register': register });
  const router = createMemoryRouter(appRoutes, { initialEntries: ['/inscription'] });
  const page = <RouterProvider router={router} />;
  render(strict ? <StrictMode>{page}</StrictMode> : page, { wrapper: harness.wrapper });
  return { harness, router };
}

/** Back qui garde l'inscription en attente jusqu'à l'appel de `respond`. */
function pendingRegister() {
  let respond: () => void = () => {
    throw new Error('Inscription non envoyée');
  };
  const register: RegisterHandler = () =>
    new Promise((resolve) => {
      respond = () => resolve(TEST_USER);
    });
  return { register, respond: () => respond() };
}

function conflict(message: string): ApiError {
  return new ApiError({ status: 409, code: 'Conflict', message });
}

function title(): HTMLElement {
  return screen.getByRole('heading', { level: 1, name: 'Créer votre compte' });
}

function field(label: RegExp): HTMLInputElement {
  return screen.getByLabelText(label);
}

function currentStep(): string | null {
  return screen.getByRole('listitem', { current: 'step' }).textContent;
}

async function completeIdentity(username = 'Sacha', email = 'ash@exemple.fr') {
  fireEvent.change(await screen.findByLabelText(/Pseudo/), { target: { value: username } });
  fireEvent.change(field(/Adresse e-mail/), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));
}

function completeSecurity(password = 'pikachu25') {
  fireEvent.change(field(/^Mot de passe/), { target: { value: password } });
  fireEvent.change(field(/^Confirmation du mot de passe/), { target: { value: password } });
  fireEvent.click(screen.getByRole('checkbox'));
}

/** Recherche par début : sous jsdom, le libellé de chargement entre dans le nom accessible. */
function createButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: /^Créer mon compte/ });
}

async function submitSecurity() {
  await act(async () => {
    fireEvent.click(createButton());
  });
}

describe('SignupPage', () => {
  it('affiche l’étape 1 dans AuthLayout, avec l’argumentaire de l’inscription côté marque', async () => {
    renderSignupPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Créer votre compte' }),
    ).toBeDefined();
    expect(currentStep()).toBe('Identité');
    const brandPanel = screen.getByRole('complementary');
    expect(
      within(brandPanel).getByText('Votre collection Pokémon TCG, enfin rangée.'),
    ).toBeDefined();
    expect(within(brandPanel).getAllByRole('listitem')).toHaveLength(4);
    expect(within(brandPanel).getByRole('figure')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Connexion' }).getAttribute('href')).toBe('/connexion');
    expect(screen.queryByText('ou')).toBeNull();
    await waitFor(() => expect(document.title).toBe('Inscription · Collectionr'));
  });

  it('ne place pas le focus sur le titre au premier affichage', async () => {
    renderSignupPage();

    await screen.findByLabelText(/Pseudo/);

    expect(document.activeElement).not.toBe(title());
  });

  it('passe à l’étape 2 sans appel réseau et y place le focus sur le titre', async () => {
    const { harness } = renderSignupPage();

    await completeIdentity();

    expect(currentStep()).toBe('Sécurité');
    expect(document.activeElement).toBe(title());
    expect(harness.client.request).not.toHaveBeenCalled();
  });

  it('retrouve la saisie des deux étapes au retour, focus sur le titre à chaque étape', async () => {
    renderSignupPage();
    await completeIdentity();
    completeSecurity();

    fireEvent.click(screen.getByRole('button', { name: 'Précédent' }));

    expect(currentStep()).toBe('Identité');
    expect(document.activeElement).toBe(title());
    expect(field(/Pseudo/).value).toBe('Sacha');
    expect(field(/Adresse e-mail/).value).toBe('ash@exemple.fr');

    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

    expect(currentStep()).toBe('Sécurité');
    expect(document.activeElement).toBe(title());
    expect(field(/^Mot de passe/).value).toBe('pikachu25');
    expect(field(/^Confirmation du mot de passe/).value).toBe('pikachu25');
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
  });

  it('crée le compte puis ouvre la connexion avec le message et l’e-mail prérempli', async () => {
    const { harness, router } = renderSignupPage();
    await completeIdentity('  Sacha ', ' ash@exemple.fr ');
    completeSecurity();

    await submitSecurity();

    expect(await screen.findByRole('heading', { level: 1, name: 'Connexion' })).toBeDefined();
    expect(harness.client.request).toHaveBeenCalledWith('/auth/register', {
      method: 'POST',
      body: {
        email: 'ash@exemple.fr',
        password: 'pikachu25',
        username: 'Sacha',
        acceptedTermsVersion: '1',
      },
    });
    expect(router.state.location.pathname).toBe('/connexion');
    expect(screen.getByText('Compte créé, vous pouvez vous connecter.')).toBeDefined();
    expect(field(/Adresse e-mail/).value).toBe('ash@exemple.fr');
  });

  it('passe le bouton en chargement pendant l’appel réseau et désactive le retour', async () => {
    const { register, respond } = pendingRegister();
    renderSignupPage(register);
    await completeIdentity();
    completeSecurity();

    await submitSecurity();

    await waitFor(() => expect(createButton().getAttribute('aria-busy')).toBe('true'));
    expect(createButton().disabled).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Précédent' }).disabled).toBe(
      true,
    );
    act(() => respond());
    expect(await screen.findByRole('heading', { level: 1, name: 'Connexion' })).toBeDefined();
  });

  it('n’envoie qu’une inscription si l’on clique de nouveau pendant le chargement', async () => {
    const { register, respond } = pendingRegister();
    const { harness } = renderSignupPage(register);
    await completeIdentity();
    completeSecurity();
    await submitSecurity();
    await waitFor(() => expect(createButton().getAttribute('aria-busy')).toBe('true'));

    await submitSecurity();

    expect(harness.client.request).toHaveBeenCalledTimes(1);
    act(() => respond());
    expect(await screen.findByRole('heading', { level: 1, name: 'Connexion' })).toBeDefined();
    expect(harness.client.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Username is already taken', /Pseudo/, 'Ce pseudo est déjà pris.'],
    ['Email is already registered', /Adresse e-mail/, 'Cette adresse e-mail est déjà utilisée.'],
  ])(
    'revient à l’étape 1 sur « %s », message et focus sur le champ concerné',
    async (backMessage, label, message) => {
      renderSignupPage(() => Promise.reject(conflict(backMessage)));
      await completeIdentity();
      completeSecurity();

      await submitSecurity();

      await waitFor(() => expect(currentStep()).toBe('Identité'));
      expect(screen.getByText(message)).toBeDefined();
      expect(field(label).getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(field(label));
      expect(field(/Pseudo/).value).toBe('Sacha');
      expect(field(/Adresse e-mail/).value).toBe('ash@exemple.fr');
    },
  );

  it.each([
    ['Username is already taken', /Pseudo/, 'Ce pseudo est déjà pris.'],
    ['Email is already registered', /Adresse e-mail/, 'Cette adresse e-mail est déjà utilisée.'],
  ])(
    'garde le message de « %s » en quittant le champ sans le modifier et reste à l’étape 1',
    async (backMessage, label, message) => {
      const { harness } = renderSignupPage(() => Promise.reject(conflict(backMessage)));
      await completeIdentity();
      completeSecurity();
      await submitSecurity();
      await waitFor(() => expect(currentStep()).toBe('Identité'));

      fireEvent.blur(field(label));
      expect(screen.getByText(message)).toBeDefined();

      fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

      expect(currentStep()).toBe('Identité');
      expect(screen.getByText(message)).toBeDefined();
      expect(document.activeElement).toBe(field(label));
      expect(harness.client.request).toHaveBeenCalledTimes(1);
    },
  );

  it('garde les mots de passe après un pseudo déjà pris, une fois le pseudo corrigé', async () => {
    const { harness } = renderSignupPage(() =>
      Promise.reject(conflict('Username is already taken')),
    );
    await completeIdentity();
    completeSecurity();
    await submitSecurity();
    await waitFor(() => expect(currentStep()).toBe('Identité'));

    fireEvent.change(field(/Pseudo/), { target: { value: 'Sacha25' } });
    expect(screen.queryByText('Ce pseudo est déjà pris.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

    expect(currentStep()).toBe('Sécurité');
    expect(document.activeElement).toBe(title());
    expect(field(/^Mot de passe/).value).toBe('pikachu25');
    expect(field(/^Confirmation du mot de passe/).value).toBe('pikachu25');
    expect(screen.getByRole('alert').textContent).toBe('');
    expect(harness.client.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      new ApiError({ status: 503, code: 'Service Unavailable', message: 'Service Unavailable' }),
      'Le service est momentanément indisponible. Réessayez dans quelques minutes.',
    ],
    [
      conflict('The terms of service have changed; review the current version before accepting'),
      'Les conditions d’utilisation ont changé : relisez-les avant de les accepter.',
    ],
  ])(
    'affiche les autres erreurs à l’étape 2 et vide les mots de passe (%s)',
    async (error, message) => {
      renderSignupPage(() => Promise.reject(error));
      await completeIdentity();
      completeSecurity();

      await submitSecurity();

      expect((await screen.findByRole('alert')).textContent).toBe(message);
      expect(currentStep()).toBe('Sécurité');
      await waitFor(() => expect(field(/^Mot de passe/).value).toBe(''));
      expect(field(/^Confirmation du mot de passe/).value).toBe('');
      expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
      expect(document.activeElement).toBe(field(/^Mot de passe/));
    },
  );

  // Comportement visible : aucun mot de passe ne revient après un échec. Le test ne vérifie pas la
  // copie gardée par la page, que « Précédent » remplace par la saisie déjà vidée de l'étape 2.
  it('ne renvoie pas les mots de passe après une erreur 503, en revenant de l’étape 1', async () => {
    renderSignupPage(() =>
      Promise.reject(new ApiError({ status: 503, code: 'Unavailable', message: 'Unavailable' })),
    );
    await completeIdentity();
    completeSecurity();
    await submitSecurity();
    await screen.findByText(/momentanément indisponible/);

    fireEvent.click(screen.getByRole('button', { name: 'Précédent' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

    expect(field(/^Mot de passe/).value).toBe('');
    expect(field(/^Confirmation du mot de passe/).value).toBe('');
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
  });

  it('garde l’identité après une erreur de l’étape 2 et n’y réaffiche pas l’erreur au retour', async () => {
    renderSignupPage(() =>
      Promise.reject(new ApiError({ status: 503, code: 'Unavailable', message: 'Unavailable' })),
    );
    await completeIdentity();
    completeSecurity();
    await submitSecurity();
    await screen.findByText(/momentanément indisponible/);

    fireEvent.click(screen.getByRole('button', { name: 'Précédent' }));

    expect(field(/Pseudo/).value).toBe('Sacha');
    expect(field(/Adresse e-mail/).value).toBe('ash@exemple.fr');

    fireEvent.click(screen.getByRole('button', { name: 'Continuer' }));

    expect(screen.getByRole('alert').textContent).toBe('');
  });

  describe('focus en mode strict de React', () => {
    it('ne place pas le focus sur le titre au premier affichage', async () => {
      renderSignupPage(undefined, { strict: true });

      await screen.findByLabelText(/Pseudo/);

      expect(document.activeElement).not.toBe(title());
    });

    it('place le focus sur le titre à chaque changement d’étape', async () => {
      renderSignupPage(undefined, { strict: true });

      await completeIdentity();
      expect(currentStep()).toBe('Sécurité');
      expect(document.activeElement).toBe(title());

      fireEvent.click(screen.getByRole('button', { name: 'Précédent' }));
      expect(currentStep()).toBe('Identité');
      expect(document.activeElement).toBe(title());
    });

    it('place le focus sur le pseudo au retour sur un pseudo déjà pris', async () => {
      renderSignupPage(() => Promise.reject(conflict('Username is already taken')), {
        strict: true,
      });
      await completeIdentity();
      completeSecurity();

      await submitSecurity();

      await waitFor(() => expect(currentStep()).toBe('Identité'));
      expect(document.activeElement).toBe(field(/Pseudo/));
    });
  });
});
