import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, ReactNode, Ref } from 'react';

import { Button, Text } from '@/components/atoms';
import { FormField, Stepper } from '@/components/molecules';
import { validateEmail, validateUsername } from '@shared/validation';

import { SIGNUP_STEPS } from '../signupSteps';

/** Valeurs de l'étape « Identité » de l'inscription. */
export interface SignupIdentityValues {
  /** Pseudo ; sans espaces en bordure une fois validé. */
  username: string;
  /** Adresse e-mail ; sans espaces en bordure une fois validée. */
  email: string;
}

/** Messages d'erreur rattachés aux champs de l'étape, déjà traduits. */
export type SignupIdentityErrors = Partial<Record<keyof SignupIdentityValues, string>>;

/** Propriétés de SignupIdentityStep. */
export interface SignupIdentityStepProps {
  /** Appelé par « Continuer », avec des valeurs valides. Aucun appel réseau à cette étape. */
  onSubmit: (values: SignupIdentityValues) => void;
  /** Destination du lien « Connexion ». */
  loginHref: string;
  /** Saisie à retrouver, au retour depuis l'étape 2. */
  initialValues?: SignupIdentityValues;
  /**
   * Erreurs renvoyées par le back (pseudo ou e-mail déjà pris), affichées dès l'arrivée sur
   * l'étape ; le focus va alors au premier champ concerné. Chacune vaut pour la valeur du champ
   * dans `initialValues` : elle reste affichée, et bloque l'envoi, tant que le champ contient cette
   * valeur. Lues au montage uniquement.
   */
  initialErrors?: SignupIdentityErrors;
  /** Connexion sociale, sous le séparateur « ou » ; sans elle, ni séparateur ni boutons. */
  socialSection?: ReactNode;
  /** Référence vers le titre, pour y placer le focus à l'arrivée sur l'étape. */
  titleRef?: Ref<HTMLElement>;
}

const EMPTY_VALUES: SignupIdentityValues = { username: '', email: '' };

const LINK_CLASSES = 'text-archive underline decoration-acier-texte';

type SignupIdentityField = keyof SignupIdentityValues;

const FORMAT_VALIDATORS: Record<SignupIdentityField, (value: string) => string | undefined> = {
  username: validateUsername,
  email: validateEmail,
};

/** Erreur du back et valeur qu'elle a refusée, pour un champ. */
interface RefusedValue {
  value: string;
  message: string;
}

type RefusedValues = Partial<Record<SignupIdentityField, RefusedValue>>;

function collectRefusedValues(
  values: SignupIdentityValues,
  errors: SignupIdentityErrors | undefined,
): RefusedValues {
  const refused: RefusedValues = {};
  for (const field of ['username', 'email'] as const) {
    const message = errors?.[field];
    if (message !== undefined) {
      refused[field] = { value: values[field].trim(), message };
    }
  }
  return refused;
}

/**
 * Étape 1 sur 2 de l'inscription (« Identité ») : pseudo et adresse e-mail, dans le panneau
 * formulaire d'AuthLayout. Le titre « Créer votre compte » est le même aux deux étapes, le Stepper
 * indique l'étape. Elle n'appelle aucun hook de données : la page garde les valeurs des deux étapes
 * et lui rend sa saisie au retour. Validation à la sortie de chaque champ et à l'envoi : le focus va
 * alors au premier champ invalide. Une valeur refusée par le back garde son message tant qu'elle n'est
 * pas modifiée, à la sortie du champ comme à l'envoi. Le bouton n'est jamais désactivé, pour que l'envoi explique
 * toujours ce qui manque. La validation native du navigateur est coupée (`noValidate`).
 */
export function SignupIdentityStep({
  onSubmit,
  loginHref,
  initialValues = EMPTY_VALUES,
  initialErrors,
  socialSection,
  titleRef,
}: SignupIdentityStepProps) {
  const [username, setUsername] = useState(initialValues.username);
  const [email, setEmail] = useState(initialValues.email);
  const [errors, setErrors] = useState<SignupIdentityErrors>(() => ({ ...initialErrors }));
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const initialErrorsRef = useRef(initialErrors);
  // Valeurs refusées par le back : le format seul ne suffit pas à les rendre valides.
  const refusedRef = useRef(collectRefusedValues(initialValues, initialErrors));

  function validateField(field: SignupIdentityField, value: string): string | undefined {
    const refused = refusedRef.current[field];
    if (refused !== undefined && value.trim() === refused.value) {
      return refused.message;
    }
    return FORMAT_VALIDATORS[field](value);
  }

  useEffect(() => {
    // Retour depuis l'étape 2 sur une erreur du back : le champ concerné reçoit le focus, et son
    // message, relié par `aria-describedby`, est lu avec lui.
    const received = initialErrorsRef.current;
    if (received?.username !== undefined) {
      usernameRef.current?.focus();
    } else if (received?.email !== undefined) {
      emailRef.current?.focus();
    }
  }, []);

  function handleUsernameChange(event: ChangeEvent<HTMLInputElement>) {
    const { value } = event.target;
    setUsername(value);
    // Un champ déjà en erreur se revalide à la saisie : le message disparaît dès qu'il est corrigé.
    if (errors.username !== undefined) {
      setErrors((current) => ({ ...current, username: validateField('username', value) }));
    }
  }

  function handleEmailChange(event: ChangeEvent<HTMLInputElement>) {
    const { value } = event.target;
    setEmail(value);
    if (errors.email !== undefined) {
      setErrors((current) => ({ ...current, email: validateField('email', value) }));
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = { username: username.trim(), email: email.trim() };
    const nextErrors: SignupIdentityErrors = {
      username: validateField('username', values.username),
      email: validateField('email', values.email),
    };
    setErrors(nextErrors);
    if (nextErrors.username !== undefined) {
      usernameRef.current?.focus();
      return;
    }
    if (nextErrors.email !== undefined) {
      emailRef.current?.focus();
      return;
    }
    onSubmit(values);
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-space-24">
      <div className="flex flex-col gap-space-8">
        <Text as="h1" variant="h2" ref={titleRef} tabIndex={titleRef ? -1 : undefined}>
          Créer votre compte
        </Text>
        <Text color="acier-texte" variant="body">
          Déjà inscrit ?{' '}
          <a href={loginHref} className={LINK_CLASSES}>
            Connexion
          </a>
        </Text>
      </div>

      <Stepper steps={SIGNUP_STEPS} currentStep={1} />

      <div className="flex flex-col gap-space-8">
        <FormField
          label="Pseudo"
          name="username"
          autoComplete="username"
          required
          value={username}
          error={errors.username}
          ref={usernameRef}
          onChange={handleUsernameChange}
          onBlur={() =>
            setErrors((current) => ({ ...current, username: validateField('username', username) }))
          }
        />
        <FormField
          label="Adresse e-mail"
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          error={errors.email}
          ref={emailRef}
          onChange={handleEmailChange}
          onBlur={() =>
            setErrors((current) => ({ ...current, email: validateField('email', email) }))
          }
        />
      </div>

      <Button type="submit" variant="primary" fullWidth>
        Continuer
      </Button>

      {socialSection !== undefined && (
        <>
          <div className="flex items-center gap-space-12">
            <span aria-hidden="true" className="flex-1 border-t border-lisere" />
            <Text variant="caption" color="acier-texte">
              ou
            </Text>
            <span aria-hidden="true" className="flex-1 border-t border-lisere" />
          </div>
          {socialSection}
        </>
      )}
    </form>
  );
}
