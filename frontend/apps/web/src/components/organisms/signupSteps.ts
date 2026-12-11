import type { StepperProps } from '@/components/molecules';

/**
 * Intitulés des étapes de l'inscription, dans l'ordre : SignupIdentityStep (1) et
 * SignupSecurityStep (2) passent les mêmes au Stepper, chacun avec son numéro d'étape.
 */
export const SIGNUP_STEPS: StepperProps['steps'] = ['Identité', 'Sécurité'];
