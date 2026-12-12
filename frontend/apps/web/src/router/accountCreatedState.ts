/**
 * État d'historique passé à la connexion après une inscription réussie. L'e-mail voyage dans l'état
 * de l'entrée d'historique, pas dans l'URL : il n'apparaît ni dans les journaux ni dans l'historique
 * affiché par le navigateur.
 */
export interface AccountCreatedState {
  /** Compte tout juste créé. */
  accountCreated: {
    /** Adresse e-mail du compte, à préremplir sur la connexion. */
    email: string;
  };
}

/**
 * État à passer à `navigate(ROUTES.login, { state })` après la création du compte.
 * @param email - Adresse e-mail du compte créé
 */
export function createAccountCreatedState(email: string): AccountCreatedState {
  return { accountCreated: { email } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Lit l'e-mail d'un compte tout juste créé dans l'état d'historique. L'état vient du navigateur :
 * toute autre forme est ignorée.
 * @param state - `location.state`
 * @returns L'adresse e-mail, ou `null` si l'arrivée ne suit pas une inscription
 */
export function readAccountCreatedEmail(state: unknown): string | null {
  if (!isRecord(state) || !isRecord(state.accountCreated)) {
    return null;
  }
  const { email } = state.accountCreated;
  return typeof email === 'string' ? email : null;
}
