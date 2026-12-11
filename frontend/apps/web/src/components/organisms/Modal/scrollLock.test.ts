import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lockScroll } from './scrollLock';

const root = document.documentElement;

beforeEach(() => {
  vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(window.innerWidth);
});

afterEach(() => {
  vi.restoreAllMocks();
  root.removeAttribute('style');
});

describe('lockScroll', () => {
  it('une levée en double ne libère pas le verrou d’un autre Modal', () => {
    const releaseFirst = lockScroll();
    const releaseSecond = lockScroll();

    releaseFirst();
    releaseFirst();
    expect(root.style.overflow).toBe('hidden');

    releaseSecond();
    expect(root.style.overflow).toBe('');
  });

  it('ajoute la barre de défilement au padding calculé de la page', () => {
    vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(window.innerWidth - 17);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      paddingRight: '8px',
    } as CSSStyleDeclaration);

    const release = lockScroll();
    expect(root.style.paddingRight).toBe('25px');

    release();
    expect(root.style.paddingRight).toBe('');
  });

  it('rétablit les styles d’origine avec leur priorité !important', () => {
    root.style.setProperty('overflow', 'scroll', 'important');
    root.style.setProperty('padding-right', '4px', 'important');
    vi.spyOn(root, 'clientWidth', 'get').mockReturnValue(window.innerWidth - 17);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      paddingRight: '4px',
    } as CSSStyleDeclaration);

    const release = lockScroll();
    expect(root.style.getPropertyValue('overflow')).toBe('hidden');
    expect(root.style.getPropertyValue('padding-right')).toBe('21px');

    release();
    expect(root.style.getPropertyValue('overflow')).toBe('scroll');
    expect(root.style.getPropertyPriority('overflow')).toBe('important');
    expect(root.style.getPropertyValue('padding-right')).toBe('4px');
    expect(root.style.getPropertyPriority('padding-right')).toBe('important');
  });
});
