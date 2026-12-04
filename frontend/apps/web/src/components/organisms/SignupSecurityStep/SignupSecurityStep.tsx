import { useId, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, Ref } from 'react';

import { Button, Checkbox, Text } from '@/components/atoms';
import { FormField, PasswordField, PasswordStrength, Stepper } from '@/components/molecules';
import {
  validateNewPassword,
  validatePasswordConfirmation,
  validateTermsAccepted,
} from '@shared/validation';

import { SIGNUP_STEPS } from '../signupSteps';

/** Valeurs de l'étape « Sécurité » de l'inscription. */
export interface SignupSecurityValues {
  /** Mot de passe, tel que saisi. */
  password: string;
  /** Confirmation du mot de passe, telle que saisie. */
  confirmation: string;
  /** Case « CGU et politique de confidentialité » cochée. */
  acceptedTerms: boolean;
}

/** Propriétés de SignupSecurityStep. */
export interface SignupSecurityStepProps {
  /**
   * Appelé par « Créer mon compte », avec des valeurs valides (case cochée). Si la promesse renvoyée
   * est rejetée, les deux mots de passe sont vidés et le mot de passe reçoit le focus ; le message
   * vient de `error`.
   */
  onSubmit: (values: SignupSecurityValues) => Promise<unknown> | void;
  /** Appelé par « Précédent », avec la saisie en l'état (non validée), pour la retrouver ensuite. */
  onBack: (values: SignupSecurityValues) => void;
  /** Création du compte en cours : bouton en chargement, nouvel envoi ignoré, « Précédent » désactivé. */
  submitting?: boolean;
  /** Message explicite du dernier échec de création du compte, déjà traduit. */
  error?: string;
  /** Saisie à retrouver, en revenant sur l'étape. */
  initialValues?: SignupSecurityValues;
  /** Référence vers le titre, pour y placer le focus à l'arrivée sur l'étape. */
  titleRef?: Ref<HTMLElement>;
}

interface FieldErrors {
  password?: string;
  confirmation?: string;
  acceptedTerms?: string;
}

const EMPTY_VALUES: SignupSecurityValues = { password: '', confirmation: '', acceptedTerms: false };

// TODO : relier « conditions générales d'utilisation » et « politique de confidentialité » à leurs
// pages quand elles existeront (aucune route pour l'instant). Checkbox accepte un libellé avec liens.
const TERMS_LABEL =
  'J’accepte les conditions générales d’utilisation et la politique de confidentialité.';

function validate(values: SignupSecurityValues): FieldErrors {
  return {
    password: validateNewPassword(values.password),
    confirmation: validatePasswordConfirmation(values.password, values.confirmation),
    acceptedTerms: validateTermsAccepted(values.acceptedTerms),
  };
}

/**
 * Étape 2 sur 2 de l'inscription (« Sécurité ») : mot de passe avec sa robustesse en temps réel,
 * confirmation, et une case obligatoire pour les CGU et la politique de confidentialité. Le titre
 * « Créer votre compte » est le même qu'à l'étape 1, le Stepper indique l'étape. Elle reçoit l'état
 * de l'envoi et l'erreur par props et n'appelle aucun hook de données. Les mots de passe sont validés
 * à la sortie de leur champ, la case à l'envoi seulement ; à l'envoi, le focus va au premier champ
 * invalide. « Créer mon compte » n'est jamais désactivé hors chargement, pour que l'envoi explique
 * toujours ce qui manque. La validation native du navigateur est coupée (`noValidate`).
 */
export function SignupSecurityStep({
  onSubmit,
  onBack,
  submitting = false,
  error,
  initialValues = EMPTY_VALUES,
  titleRef,
}: SignupSecurityStepProps) {
  const [password, setPassword] = useState(initialValues.password);
  const [confirmation, setConfirmation] = useState(initialValues.confirmation);
  const [acceptedTerms, setAcceptedTerms] = useState(initialValues.acceptedTerms);
  const [errors, setErrors] = useState<FieldErrors>({});
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const termsRef = useRef<HTMLInputElement>(null);
  const termsId = useId();

  function handlePasswordChange(event: ChangeEvent<HTMLInputElement>) {
    const { value } = event.target;
    setPassword(value);
    // Un champ déjà en erreur se revalide à la saisie : le message disparaît dès qu'il est corrigé.
    // La confirmation en erreur dépend aussi du mot de passe : elle se revalide avec lui.
    setErrors((current) => ({
      ...current,
      ...(current.password !== undefined && { password: validateNewPassword(value) }),
      ...(current.confirmation !== undefined && {
        confirmation: validatePasswordConfirmation(value, confirmation),
      }),
    }));
  }

  function handleConfirmationChange(event: ChangeEvent<HTMLInputElement>) {
    const { value } = event.target;
    setConfirmation(value);
    if (errors.confirmation !== undefined) {
      setErrors((current) => ({
        ...current,
        confirmation: validatePasswordConfirmation(password, value),
      }));
    }
  }

  function handleTermsChange(event: ChangeEvent<HTMLInputElement>) {
    const { checked } = event.target;
    setAcceptedTerms(checked);
    if (errors.acceptedTerms !== undefined) {
      setErrors((current) => ({ ...current, acceptedTerms: validateTermsAccepted(checked) }));
    }
  }

  function handleBack() {
    onBack({ password, confirmation, acceptedTerms });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const values = { password, confirmation, acceptedTerms };
    const nextErrors = validate(values);
    setErrors(nextErrors);
    if (nextErrors.password !== undefined) {
      passwordRef.current?.focus();
      return;
    }
    if (nextErrors.confirmation !== undefined) {
      confirmationRef.current?.focus();
      return;
    }
    if (nextErrors.acceptedTerms !== undefined) {
      termsRef.current?.focus();
      return;
    }

    try {
      await onSubmit(values);
    } catch {
      // Création refusée : la case reste cochée, les mots de passe sont à ressaisir. Le message
      // affiché vient de la prop `error`, fournie par la page.
      setPassword('');
      setConfirmation('');
      passwordRef.current?.focus();
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-space-24">
      <Text as="h1" variant="h2" ref={titleRef} tabIndex={titleRef ? -1 : undefined}>
        Créer votre compte
      </Text>

      <Stepper steps={SIGNUP_STEPS} currentStep={2} />

      <div className="flex flex-col gap-space-8">
        <div className="flex flex-col gap-space-4">
          <FormField
            label="Mot de passe"
            required
            error={errors.password}
            renderControl={(control) => (
              <PasswordField
                {...control}
                name="password"
                autoComplete="new-password"
                value={password}
                ref={passwordRef}
                onChange={handlePasswordChange}
                onBlur={() =>
                  setErrors((current) => ({ ...current, password: validateNewPassword(password) }))
                }
              />
            )}
          />
          <PasswordStrength password={password} />
        </div>
        <FormField
          label="Confirmation du mot de passe"
          required
          error={errors.confirmation}
          renderControl={(control) => (
            <PasswordField
              {...control}
              name="password-confirmation"
              autoComplete="new-password"
              value={confirmation}
              ref={confirmationRef}
              onChange={handleConfirmationChange}
              onBlur={() =>
                setErrors((current) => ({
                  ...current,
                  confirmation: validatePasswordConfirmation(password, confirmation),
                }))
              }
            />
          )}
        />
        <Checkbox
          id={termsId}
          name="acceptedTerms"
          label={TERMS_LABEL}
          required
          checked={acceptedTerms}
          error={errors.acceptedTerms}
          ref={termsRef}
          onChange={handleTermsChange}
        />
      </div>

      <div className="flex flex-col gap-space-16">
        <div role="alert">
          {error !== undefined && error !== '' && (
            <Text color="alerte" variant="body">
              {error}
            </Text>
          )}
        </div>
        <div className="flex gap-space-12">
          <Button type="button" variant="ghost" disabled={submitting} onClick={handleBack}>
            Précédent
          </Button>
          <div className="flex-1">
            <Button
              type="submit"
              variant="primary"
              fullWidth
              loading={submitting}
              loadingLabel="Création…"
            >
              Créer mon compte
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}
