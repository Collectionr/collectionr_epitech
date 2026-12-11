import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SignupBrandPanel } from './SignupBrandPanel';

describe('SignupBrandPanel', () => {
  it('affiche le nom de l’application et la phrase d’accroche', () => {
    render(<SignupBrandPanel />);

    expect(screen.getByText('Collectionr')).toBeDefined();
    expect(screen.getByText('Votre collection Pokémon TCG, enfin rangée.')).toBeDefined();
  });

  it('ne rend aucun titre : le h1 de la page reste celui du formulaire', () => {
    render(<SignupBrandPanel />);

    expect(screen.queryAllByRole('heading')).toHaveLength(0);
  });

  it('liste les quatre points forts dans l’ordre, numérotés de 01 à 04', () => {
    render(<SignupBrandPanel />);

    const items = within(screen.getByRole('list')).getAllByRole('listitem');

    expect(items).toHaveLength(4);
    expect(items.map((item) => item.textContent)).toEqual([
      '01Toute votre collection au même endroitChaque carte, chaque édition, chaque exemplaire.',
      '02Ajout en quelques secondesÀ la main aujourd’hui, au scan demain.',
      '03La valeur de vos cartesSuivez ce que vaut votre collection.',
      '04Web et mobileVotre collection vous suit partout.',
    ]);
  });

  it('affiche le témoignage en citation, avec son auteur en légende', () => {
    render(<SignupBrandPanel />);

    const testimonial = screen.getByRole('figure');
    const quote = testimonial.querySelector('blockquote');
    const caption = testimonial.querySelector('figcaption');

    expect(quote?.textContent).toContain('Pikachu Illustrator');
    expect(caption?.textContent).toContain('Logan Paul');
  });
});
