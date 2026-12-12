import { createRequire } from 'node:module';

import postcss from 'postcss';
import { cssToReactNativeRuntime } from 'react-native-css-interop/css-to-rn';
import tailwindcss from 'tailwindcss';
import type { Config } from 'tailwindcss';
import { describe, expect, it } from 'vitest';

import {
  breakpoints,
  borders,
  colors,
  fonts,
  fontWeights,
  motion,
  opacity,
  sizing,
  spacing,
  typography,
} from '../packages/shared/src/tokens';

const require = createRequire(import.meta.url);
const classes =
  'text-display text-h1 text-data text-button-label bg-ecrin bg-lisere p-space-16 transition-opacity duration-snap focus-indicator font-bold font-sans font-mono font-sans-extrabold font-mono-semibold h-control h-control-compact p-control border-alerte/lisere-active h-badge min-w-badge max-w-form max-w-topbar-search max-w-modal-sm max-w-modal-md backdrop:bg-ecrin/scrim w-sidebar animate-fade-in animate-modal-in animate-fade-out backdrop:animate-fade-in animate-spin animate-pulse';

async function compile(platform: 'web' | 'mobile') {
  const config = require(
    `../apps/${platform}/tailwind.config.${platform === 'web' ? 'cjs' : 'js'}`,
  ) as Config;
  return postcss([tailwindcss({ ...config, content: [{ raw: classes }] })]).process(
    '@tailwind base; @tailwind utilities;',
    { from: undefined },
  );
}

describe('raccordement du design system', () => {
  it('génère les styles web, le breakpoint, le focus et les durées réduites depuis les tokens', async () => {
    const { root, css } = await compile('web');
    expect(css).toContain(`background-color: ${colors.ecrin}`);
    expect(css).toContain(`padding: ${spacing['space-16']}px`);
    expect(css).toContain(`font-size: ${typography.h1.compactSize}px`);
    expect(css).toContain(`@media (min-width: ${breakpoints.desktop}px)`);
    expect(css).toContain(`font-size: ${typography.h1.size}px`);
    expect(css).toContain('font-variant-numeric: tabular-nums');
    expect(css).toContain(':focus-visible');
    expect(css).toContain(`font-weight: ${fontWeights.bold}`);
    expect(css).toContain(`cubic-bezier(${motion.easing.join(',')})`);
    for (const [selector, family] of [
      ['.text-h1', 'sans'],
      ['.font-sans', 'sans'],
      ['.text-data', 'mono'],
      ['.font-mono', 'mono'],
    ] as const) {
      const declarations: string[] = [];
      root.walkRules(selector, (rule) => {
        rule.walkDecls('font-family', (declaration) => {
          declarations.push(declaration.value);
        });
      });
      expect(declarations.length).toBeGreaterThan(0);
      for (const value of declarations) {
        for (const fallback of fonts[family].fallback) expect(value).toContain(fallback);
      }
    }
    let lisere = '';
    root.walkRules('.bg-lisere', (rule) => {
      rule.walkDecls('background-color', (declaration) => {
        lisere = declaration.value;
      });
    });
    const rgb = [1, 3, 5].map((offset) =>
      Number.parseInt(colors.archive.slice(offset, offset + 2), 16),
    );
    expect(lisere.replaceAll(' ', '')).toBe(`rgba(${rgb.join(',')},${opacity.lisere})`);
    // La hauteur de contrôle n'élargit pas l'échelle d'espacement.
    expect(css).toContain(`height: ${sizing.control}px`);
    expect(css).toContain(`height: ${sizing['control-compact']}px`);
    expect(css).not.toContain('.p-control');
    expect(css).toContain(`min-width: ${sizing.badge}px`);
    expect(css).toContain(`max-width: ${sizing.form}px`);
    expect(css).toContain(`max-width: ${sizing['topbar-search']}px`);
    expect(css).toContain(`width: ${sizing.sidebar}px`);
    // Fondus et entrée du Modal, aux durées des tokens ; aucune animation générique de Tailwind.
    expect(css).toContain('@keyframes fade-in');
    expect(css).toContain('animation: fade-in var(--duration-snap)');
    expect(css).toContain('@keyframes modal-in');
    expect(css).toContain(`transform: translateY(${spacing['space-8']}px)`);
    expect(css).toContain('animation: modal-in var(--duration-snap)');
    expect(css).toContain('@keyframes fade-out');
    expect(css).toMatch(/animation: fade-out var\(--duration-instant\) [^;]+ forwards/);
    let backdropAnimation = '';
    root.walkRules(/animate-fade-in::backdrop$/, (rule) => {
      rule.walkDecls('animation', (declaration) => {
        backdropAnimation = declaration.value;
      });
    });
    expect(backdropAnimation).toContain('fade-in var(--duration-snap)');
    expect(css).not.toContain('.animate-spin');
    expect(css).not.toContain('.animate-pulse');
    // Les opacités de liséré s'appliquent aussi à une couleur pleine (Button danger).
    let alerteActive = '';
    root.walkRules('.border-alerte\\/lisere-active', (rule) => {
      rule.walkDecls('border-color', (declaration) => {
        alerteActive = declaration.value;
      });
    });
    expect(alerteActive).toContain(`/ ${opacity['lisere-active']}`);
    // Largeurs du Modal et fond assombri : Écrin à l'opacité scrim, sur le pseudo-élément ::backdrop.
    expect(css).toContain(`max-width: ${sizing['modal-sm']}px`);
    expect(css).toContain(`max-width: ${sizing['modal-md']}px`);
    let scrim = '';
    root.walkRules(/::backdrop$/, (rule) => {
      rule.walkDecls('background-color', (declaration) => {
        scrim = declaration.value;
      });
    });
    const ecrinRgb = [1, 3, 5].map((offset) =>
      Number.parseInt(colors.ecrin.slice(offset, offset + 2), 16),
    );
    expect(scrim).toBe(`rgb(${ecrinRgb.join(' ')} / ${opacity.scrim})`);
    let overrideIndex = -1;
    let bodyIndex = -1;
    let index = 0;
    root.walkRules((rule) => {
      if (rule.selector === '.text-data') bodyIndex = index;
      if (rule.selector === '.font-mono-semibold') {
        overrideIndex = index;
        expect(rule.toString()).toContain(`font-weight: ${fontWeights.semibold}`);
      }
      index++;
    });
    expect(overrideIndex).toBeGreaterThan(bodyIndex);
    root.walkRules('.text-button-label', (rule) => {
      expect(rule.nodes.some((node) => node.type === 'decl' && node.prop === 'line-height')).toBe(
        false,
      );
    });
    let reducedDurations = 0;
    root.walkAtRules('media', (rule) => {
      if (rule.params !== '(prefers-reduced-motion: reduce)') return;
      rule.walkDecls(/^--duration-/, (declaration) => {
        expect(declaration.value).toBe(`${motion.reducedDuration}ms`);
        reducedDurations += 1;
      });
    });
    expect(reducedDurations).toBe(Object.keys(motion.duration).length);
  });

  it('produit des styles natifs exploitables avec les fontes embarquées et reduced motion', async () => {
    const { css } = await compile('mobile');
    const native = cssToReactNativeRuntime(css);
    const rules = native.rules;
    expect(rules?.['focus-indicator']).toMatchObject({
      focus: true,
      n: [
        expect.objectContaining({
          pseudoClasses: { focus: true },
          d: [
            [
              expect.objectContaining({
                outlineWidth: borders.focus.width,
                outlineOffset: borders.focus.offset,
                outlineColor: borders.focus.color.toLowerCase(),
                outlineStyle: 'solid',
              }),
            ],
          ],
        }),
      ],
    });
    expect(rules?.['text-data']?.warnings).toBeUndefined();
    expect(JSON.stringify(rules?.['text-data'])).toContain(fonts.mono.native[500]);
    expect(JSON.stringify(rules?.['text-h1'])).toContain(fonts.sans.native[700]);
    expect(rules?.['font-bold']).toBeUndefined();
    expect(rules?.['animate-fade-in']).toBeUndefined();
    expect(rules?.['animate-modal-in']).toBeUndefined();
    expect(rules?.['animate-fade-out']).toBeUndefined();
    expect(JSON.stringify(rules?.['font-sans-extrabold'])).toContain(fonts.sans.native[800]);
    expect(JSON.stringify(rules?.['font-mono-semibold'])).toContain(fonts.mono.native[600]);
    const transitions = rules?.['duration-snap']?.n;
    expect(
      transitions?.some((rule) =>
        rule.transition?.duration?.some((duration) => duration.value === motion.duration.snap),
      ),
    ).toBe(true);
    expect(
      transitions?.some(
        (rule) =>
          JSON.stringify(rule.media ?? []).includes('prefers-reduced-motion') &&
          rule.transition?.duration?.some((duration) => duration.value === motion.reducedDuration),
      ),
    ).toBe(true);
  });
});
