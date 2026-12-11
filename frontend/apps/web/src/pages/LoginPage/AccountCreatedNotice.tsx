import { Text } from '@/components/atoms';

/** Message affiché en tête de la connexion juste après la création du compte. */
export function AccountCreatedNotice() {
  return (
    <div role="status">
      <Text variant="body">Compte créé, vous pouvez vous connecter.</Text>
    </div>
  );
}
