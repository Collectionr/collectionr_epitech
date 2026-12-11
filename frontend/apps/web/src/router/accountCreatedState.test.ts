import { describe, expect, it } from 'vitest';

import { createAccountCreatedState, readAccountCreatedEmail } from './accountCreatedState';

describe('état d’historique après inscription', () => {
  it('relit l’e-mail de l’état créé après l’inscription', () => {
    expect(readAccountCreatedEmail(createAccountCreatedState('ash@exemple.fr'))).toBe(
      'ash@exemple.fr',
    );
  });

  it.each([
    null,
    undefined,
    'ash@exemple.fr',
    {},
    { accountCreated: null },
    { accountCreated: 'ash@exemple.fr' },
    { accountCreated: {} },
    { accountCreated: { email: 42 } },
  ])('ignore un état d’une autre forme (%o)', (state) => {
    expect(readAccountCreatedEmail(state)).toBeNull();
  });
});
