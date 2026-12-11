/** Nom de l'application affiché dans les interfaces web et mobile. */
export const APP_NAME = 'Collectionr';

/**
 * Version des conditions d'utilisation acceptée à l'inscription (`acceptedTermsVersion`). Elle doit
 * suivre le back (`TERMS_VERSION`, `backend/.env.example`), qui ne l'expose par aucune route : sans
 * correspondance, l'inscription est refusée (409, « Les conditions d'utilisation ont changé »).
 */
export const TERMS_VERSION = '1';
