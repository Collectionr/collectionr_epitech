import type { Meta, StoryObj } from '@storybook/react-vite';

import { SignupSecurityStep } from './SignupSecurityStep';

const meta = {
  title: 'SignupSecurityStep',
  component: SignupSecurityStep,
  args: {
    submitting: false,
    onSubmit: () => undefined,
    onBack: () => undefined,
  },
  argTypes: {
    titleRef: { control: false },
  },
  decorators: [
    (Story) => (
      <div className="max-w-form">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SignupSecurityStep>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Étape vide : « Créer mon compte » reste désactivé, la phrase sous le bouton en donne la raison. */
export const ParDefaut: Story = { name: 'Par défaut' };

/** Création du compte en cours : libellé de chargement, « Précédent » désactivé. */
export const EnCours: Story = {
  name: 'Création en cours',
  args: {
    submitting: true,
    initialValues: { password: 'pikachu25', confirmation: 'pikachu25', acceptedTerms: true },
  },
};

/** Échec de la création du compte : message explicite au-dessus des boutons. */
export const Echec: Story = {
  name: 'Échec de la création',
  args: {
    error: 'Le service est momentanément indisponible. Réessayez dans quelques minutes.',
    initialValues: { password: '', confirmation: '', acceptedTerms: true },
  },
};
