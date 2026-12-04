import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { Text } from '@/components/atoms';
import { SignupIdentityStep, SignupSecurityStep } from '@/components/organisms';
import type {
  SignupIdentityErrors,
  SignupIdentityValues,
  SignupSecurityValues,
} from '@/components/organisms';
import { AuthLayout } from '@/components/templates';
import { useDocumentTitle } from '@/router/useDocumentTitle';
import { useRegister } from '@shared/hooks';

import { createAccountCreatedState } from '@/router/accountCreatedState';
import { ROUTES } from '@/router/routes';
import { APP_NAME, TERMS_VERSION } from '@shared/constants';
import { translateAuthError } from '@shared/utils';

/** Étape affichée : 1 « Identité », 2 « Sécurité ». */
type SignupStep = 1 | 2;

const EMPTY_IDENTITY: SignupIdentityValues = { username: '', email: '' };

const EMPTY_SECURITY: SignupSecurityValues = {
  password: '',
  confirmation: '',
  acceptedTerms: false,
};

/**
 * Inscription (UC-01) : AuthLayout et les deux étapes du formulaire, seule page à appeler
 * `useRegister`. Elle garde l'étape affichée et la saisie des deux étapes, qui se retrouve à chaque
 * retour. Au changement d'étape, le focus va au titre de la nouvelle étape, sauf au retour sur une
 * erreur du back (pseudo ou e-mail déjà pris) : l'étape 1 place alors le focus sur le champ concerné.
 * Le back n'ouvre pas de session : après la création du compte, la page envoie vers la connexion,
 * avec l'e-mail à préremplir et le message « Compte créé ».
 */
export function SignupPage() {
  useDocumentTitle('Inscription');
  const register = useRegister();
  const navigate = useNavigate();
  const [step, setStep] = useState<SignupStep>(1);
  const [identity, setIdentity] = useState(EMPTY_IDENTITY);
  const [security, setSecurity] = useState(EMPTY_SECURITY);
  const [identityErrors, setIdentityErrors] = useState<SignupIdentityErrors>();
  const titleRef = useRef<HTMLElement>(null);
  const shownStepRef = useRef(step);

  useEffect(() => {
    // Comparaison avec l'étape déjà affichée : rien au premier affichage, ni au double passage des
    // effets du mode strict de React.
    if (shownStepRef.current === step) {
      return;
    }
    shownStepRef.current = step;
    if (step === 1 && identityErrors !== undefined) {
      return;
    }
    titleRef.current?.focus();
  }, [step, identityErrors]);

  const translatedError = register.error ? translateAuthError(register.error) : undefined;

  function handleIdentitySubmit(values: SignupIdentityValues) {
    setIdentity(values);
    setIdentityErrors(undefined);
    setStep(2);
  }

  function handleBack(values: SignupSecurityValues) {
    setSecurity(values);
    // L'échec affiché à l'étape 2 ne doit pas y réapparaître au retour suivant.
    register.reset();
    setStep(1);
  }

  async function handleSecuritySubmit(values: SignupSecurityValues) {
    setSecurity(values);
    try {
      await register.mutateAsync({
        email: identity.email,
        password: values.password,
        username: identity.username,
        acceptedTermsVersion: TERMS_VERSION,
      });
    } catch (error) {
      const { field, message } = translateAuthError(error);
      if (field === undefined) {
        // Message dans l'alerte de l'étape 2, qui vide ses mots de passe sur ce rejet : la saisie
        // gardée ici les oublie aussi, seule la case reste.
        setSecurity({ ...values, password: '', confirmation: '' });
        throw error;
      }
      // Pseudo ou e-mail déjà pris : retour à l'étape 1, message sur le champ. Les mots de passe,
      // gardés ici, se retrouvent à l'étape 2.
      setIdentityErrors({ [field]: message });
      setStep(1);
      return;
    }
    void navigate(ROUTES.login, { state: createAccountCreatedState(identity.email) });
  }

  return (
    <AuthLayout
      brandPanel={
        <Text as="p" variant="h1">
          {APP_NAME}
        </Text>
      }
      formPanel={
        step === 1 ? (
          <SignupIdentityStep
            onSubmit={handleIdentitySubmit}
            loginHref={ROUTES.login}
            initialValues={identity}
            initialErrors={identityErrors}
            titleRef={titleRef}
          />
        ) : (
          <SignupSecurityStep
            onSubmit={handleSecuritySubmit}
            onBack={handleBack}
            submitting={register.isPending}
            error={translatedError?.field === undefined ? translatedError?.message : undefined}
            initialValues={security}
            titleRef={titleRef}
          />
        )
      }
    />
  );
}
