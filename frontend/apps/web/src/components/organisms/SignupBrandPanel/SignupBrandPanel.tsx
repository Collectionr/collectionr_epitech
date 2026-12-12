import { Text } from '@/components/atoms';
import { APP_NAME } from '@shared/constants';
import { fontWeights } from '@shared/tokens';

/** Point fort de l'argumentaire : intitulé court et une phrase d'explication. */
interface SignupHighlight {
  title: string;
  description: string;
}

const TAGLINE = 'Votre collection Pokémon TCG, enfin rangée.';

const HIGHLIGHTS: readonly SignupHighlight[] = [
  {
    title: 'Toute votre collection au même endroit',
    description: 'Chaque carte, chaque édition, chaque exemplaire.',
  },
  {
    title: 'Ajout en quelques secondes',
    description: 'À la main aujourd’hui, au scan demain.',
  },
  {
    title: 'La valeur de vos cartes',
    description: 'Suivez ce que vaut votre collection.',
  },
  {
    title: 'Web et mobile',
    description: 'Votre collection vous suit partout.',
  },
];

// TODO : citation inventée, attribuée pour rire à une personnalité réelle : contenu de maquette, à
// remplacer par un vrai témoignage (avec l'accord de son auteur) avant toute mise en ligne publique.
const TESTIMONIAL = {
  quote:
    '« J’aurais dû ranger mon Pikachu Illustrator dans Collectionr plutôt qu’autour de mon cou. »',
  author: 'Logan Paul',
  role: 'Propriétaire du Pikachu Illustrator le plus cher du monde',
} as const;

/** Numéro affiché devant un point fort : 01, 02… */
function highlightNumber(index: number): string {
  return String(index + 1).padStart(2, '0');
}

/**
 * Contenu du panneau de marque d'AuthLayout pour l'inscription (Inscription V2, node Figma 684:7) :
 * nom de l'application, phrase d'accroche, quatre points forts et un témoignage. Contenu fixe, sans
 * prop ni donnée. L'accroche n'est pas un titre : le seul `h1` de la page reste celui du formulaire,
 * et le panneau, masqué sous le seuil desktop, ne doit pas porter la hiérarchie des titres.
 */
export function SignupBrandPanel() {
  return (
    <div className="flex flex-1 flex-col justify-between gap-space-48">
      <Text as="p" variant="h2" weight={fontWeights.bold}>
        {APP_NAME}
      </Text>

      <div className="flex flex-col gap-space-32">
        <Text as="p" variant="h1">
          {TAGLINE}
        </Text>
        <ul className="flex flex-col gap-space-24">
          {HIGHLIGHTS.map((highlight, index) => (
            <li key={highlight.title} className="flex gap-space-16">
              <Text variant="data" color="acier-texte">
                {highlightNumber(index)}
              </Text>
              <div className="flex flex-col gap-space-4">
                <Text variant="body" weight={fontWeights.bold}>
                  {highlight.title}
                </Text>
                <Text variant="body" color="acier-texte">
                  {highlight.description}
                </Text>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <figure className="flex flex-col gap-space-12 border-t border-lisere pt-space-24">
        <blockquote>
          <Text variant="body">{TESTIMONIAL.quote}</Text>
        </blockquote>
        <figcaption className="flex flex-col">
          <Text variant="body" weight={fontWeights.bold}>
            {TESTIMONIAL.author}
          </Text>
          <Text variant="caption" color="acier-texte">
            {TESTIMONIAL.role}
          </Text>
        </figcaption>
      </figure>
    </div>
  );
}
