import type { Meta, StoryObj } from '@storybook/react-vite';

import { Text } from '@/components/atoms';

import { SignupIdentityStep } from './SignupIdentityStep';

/** Repère neutre : aucun logo de fournisseur n'est intégré (COLLR-584, hors Alpha). */
const SOCIAL_SLOT = (
  <div className="flex flex-col items-center gap-space-8 border border-dashed border-lisere-hover p-space-24">
    <Text variant="data">socialSection</Text>
    <Text variant="caption" color="acier-texte">
      Boutons de connexion sociale (COLLR-584)
    </Text>
  </div>
);

const SAVED_VALUES = { username: 'Sacha', email: 'ash@exemple.fr' };

const meta = {
  title: 'SignupIdentityStep',
  component: SignupIdentityStep,
  args: {
    loginHref: '/connexion',
    onSubmit: () => undefined,
  },
  argTypes: {
    socialSection: { control: false },
    titleRef: { control: false },
  },
  decorators: [
    (Story) => (
      <div className="max-w-form">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SignupIdentityStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Étape vide ; « Continuer » sans saisie montre la validation et le focus. */
export const ParDefaut: Story = { name: 'Par défaut' };

/** Retour depuis l'étape 2 : la saisie est retrouvée. */
export const SaisieRetrouvee: Story = {
  name: 'Saisie retrouvée',
  args: { initialValues: SAVED_VALUES },
};

/** Retour après un refus du back : message sur le champ concerné, qui reçoit le focus. */
export const PseudoDejaPris: Story = {
  name: 'Pseudo déjà pris',
  args: {
    initialValues: SAVED_VALUES,
    initialErrors: { username: 'Ce pseudo est déjà pris.' },
  },
};

/** Emplacement de la connexion sociale, sous le séparateur « ou ». */
export const AvecConnexionSociale: Story = {
  name: 'Avec connexion sociale',
  args: { socialSection: SOCIAL_SLOT },
};
