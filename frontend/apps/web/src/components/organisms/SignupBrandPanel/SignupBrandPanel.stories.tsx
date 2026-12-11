import type { Meta, StoryObj } from '@storybook/react-vite';

import { SignupBrandPanel } from './SignupBrandPanel';

const meta = {
  title: 'SignupBrandPanel',
  component: SignupBrandPanel,
  parameters: { layout: 'fullscreen' },
  decorators: [
    // Reprend le panneau de marque d'AuthLayout : fond, marges et demi-largeur desktop.
    (Story) => (
      <div className="flex min-h-dvh w-1/2 flex-col bg-ecrin-elevated p-space-64">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SignupBrandPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Argumentaire de l'inscription, tel qu'affiché à gauche du formulaire au-delà de 1280 px. */
export const ParDefaut: Story = { name: 'Par défaut' };
