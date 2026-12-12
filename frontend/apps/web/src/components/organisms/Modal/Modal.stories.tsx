import { useRef, useState } from 'react';
import type { FormEvent } from 'react';

import type { Meta, StoryObj } from '@storybook/react-vite';

import { Button } from '@/components/atoms';
import { FormField } from '@/components/molecules';

import { Modal } from './Modal';

/** Durée simulée de la suppression dans la story « Soumission en cours ». */
const DEMO_SUBMIT_DURATION_MS = 3000;

/**
 * Le Modal est contrôlé : chaque story tient son état `open` et l'ouvre par un bouton, pour
 * vérifier le focus initial, le retour du focus au déclencheur et le blocage du défilement.
 */
const meta = {
  title: 'Modal',
  component: Modal,
  args: { open: false, onClose: () => undefined, title: 'Modal' },
  parameters: { controls: { disable: true } },
} satisfies Meta<typeof Modal>;

export default meta;
type Story = StoryObj<typeof meta>;

function ConfirmationDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Dupliquer la collection
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        variant="confirm"
        title="Dupliquer la collection ?"
        message="Une copie de « Base Set » sera créée avec ses 102 cartes."
        confirmLabel="Dupliquer"
        onConfirm={() => setOpen(false)}
      />
    </>
  );
}

/** Confirmation ordinaire : le focus initial va à l'action. */
export const Confirmation: Story = {
  render: () => <ConfirmationDemo />,
};

function DangerDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Supprimer la collection
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        variant="confirm"
        tone="danger"
        title="Supprimer la collection ?"
        message="La collection « Base Set » et ses 102 cartes seront supprimées définitivement. Cette action est irréversible."
        confirmLabel="Supprimer la collection"
        onConfirm={() => setOpen(false)}
      />
    </>
  );
}

/** Action destructrice irréversible : le focus initial va à « Annuler », jamais à l'action. */
export const Danger: Story = {
  render: () => <DangerDemo />,
};

function ShortFormDemo() {
  const [open, setOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOpen(false);
  }

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Renommer la collection
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Renommer la collection"
        description="Le nouveau nom apparaît dans Ma Collection."
        actions={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Annuler
            </Button>
            {/* Button n'a pas d'attribut `form` : l'action soumet le formulaire du contenu. */}
            <Button variant="primary" onClick={() => formRef.current?.requestSubmit()}>
              Enregistrer
            </Button>
          </>
        }
      >
        <form ref={formRef} onSubmit={handleSubmit}>
          <FormField label="Nom de la collection" defaultValue="Base Set" required />
        </form>
      </Modal>
    </>
  );
}

/** Formulaire court : le focus initial va au premier champ ; Entrée soumet le formulaire. */
export const FormulaireCourt: Story = {
  name: 'Formulaire court',
  render: () => <ShortFormDemo />,
};

function SubmittingDemo() {
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  function handleConfirm() {
    setSubmitting(true);
    setTimeout(() => {
      setSubmitting(false);
      setOpen(false);
    }, DEMO_SUBMIT_DURATION_MS);
  }

  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        Supprimer la collection
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        dismissible={!submitting}
        variant="confirm"
        tone="danger"
        title="Supprimer la collection ?"
        message="La collection « Base Set » et ses 102 cartes seront supprimées définitivement. Cette action est irréversible."
        confirmLabel="Supprimer la collection"
        confirmLoading={submitting}
        confirmLoadingLabel="Suppression…"
        onConfirm={handleConfirm}
      />
    </>
  );
}

/**
 * Pendant la suppression (3 s simulées), Échap, le bouton fermer, le clic sur le fond et
 * « Annuler » restent sans effet ; le Modal se ferme à la fin.
 */
export const SoumissionEnCours: Story = {
  name: 'Soumission en cours',
  render: () => <SubmittingDemo />,
};
