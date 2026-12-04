import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Text } from '@/components/atoms';
import { LoginForm } from '@/components/organisms';
import { AuthLayout } from '@/components/templates';
import { useDocumentTitle } from '@/router/useDocumentTitle';
import { useLogin, useSessionExpiredNotice } from '@shared/hooks';

import { readAccountCreatedEmail } from '@/router/accountCreatedState';
import { ROUTES } from '@/router/routes';
import { APP_NAME } from '@shared/constants';
import { translateAuthError } from '@shared/utils';

import { AccountCreatedNotice } from './AccountCreatedNotice';
import { SessionExpiredNotice } from './SessionExpiredNotice';

/**
 * Connexion (UC-01) : AuthLayout et LoginForm, seule page à appeler `useLogin`. Elle ne navigue
 * pas après une connexion réussie : la garde des pages visiteurs (`RedirectIfAuthenticated`)
 * envoie vers la page demandée (`redirect`), sinon vers le Dashboard.
 *
 * Après une inscription, l'état d'historique porte l'e-mail du compte créé : il est lu une seule
 * fois à l'arrivée (message « Compte créé » et e-mail prérempli pendant la visite), puis l'entrée
 * d'historique est remplacée sans état, pour qu'un rechargement ne les réaffiche pas.
 */
export function LoginPage() {
  useDocumentTitle('Connexion');
  const login = useLogin();
  const sessionExpired = useSessionExpiredNotice();
  const location = useLocation();
  const navigate = useNavigate();
  const [createdAccountEmail] = useState(() => readAccountCreatedEmail(location.state));

  useEffect(() => {
    if (readAccountCreatedEmail(location.state) === null) {
      return;
    }
    // Même adresse (dont `redirect`), sans état : l'information ne vit plus que dans ce rendu.
    void navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: null },
    );
  }, [location, navigate]);

  function renderNotice() {
    if (createdAccountEmail !== null) {
      return <AccountCreatedNotice />;
    }
    return sessionExpired ? <SessionExpiredNotice /> : undefined;
  }

  return (
    <AuthLayout
      brandPanel={
        <Text as="p" variant="h1">
          {APP_NAME}
        </Text>
      }
      formPanel={
        <LoginForm
          onSubmit={(credentials) => login.mutateAsync(credentials)}
          submitting={login.isPending}
          error={login.error ? translateAuthError(login.error).message : undefined}
          signupHref={ROUTES.signup}
          forgotPasswordHref={ROUTES.forgotPassword}
          notice={renderNotice()}
          initialEmail={createdAccountEmail ?? undefined}
        />
      }
    />
  );
}
