import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { cues } from '#lib/layout/lines.js';

const css = readFileSync(new URL('layout.css', import.meta.url), 'utf8');
const appHtml = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const manifest = JSON.parse(
  readFileSync(
    new URL('../../static/manifest.webmanifest', import.meta.url),
    'utf8'
  )
) as { readonly background_color?: string; readonly theme_color?: string };
const AA = 4.5;

const block = (opening: string) => {
  const start = css.indexOf(opening);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
};

const tokens = (scope: string) =>
  new Map(
    [...scope.matchAll(/--([\w-]+):\s*oklch\(([^)]+)\)/g)].map(
      ([, name, value]) => [name!, value!.split(/\s+/).map(Number)] as const
    )
  );

const linearSrgb = ([lightness, chroma, hue]: readonly number[]) => {
  const radians = (hue! * Math.PI) / 180;
  const a = chroma! * Math.cos(radians);
  const b = chroma! * Math.sin(radians);
  const l = (lightness! + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness! - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness! - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ];
};

const gammaSrgb = (channel: number) => {
  const clamped = Math.min(1, Math.max(0, channel));
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * clamped ** (1 / 2.4) - 0.055;
};

const hexSrgb = (color: readonly number[]) =>
  `#${linearSrgb(color)
    .map((channel) =>
      Math.round(gammaSrgb(channel) * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`;

const themeColorMeta = (scheme: 'light' | 'dark') => {
  for (const [tag] of appHtml.matchAll(/<meta\b[^>]*>/g)) {
    if (
      /name=["']theme-color["']/.test(tag) &&
      new RegExp(`media=["']\\(prefers-color-scheme:\\s*${scheme}\\)["']`).test(
        tag
      )
    )
      return tag.match(/content=["']([^"']+)["']/)?.[1];
  }
  return undefined;
};

const cueRules = () =>
  new Map(
    [
      ...css.matchAll(
        /\[data-colors=['"]on['"]\]\s+\[data-cue=['"]([\w-]+)['"]\]\s*\{([^}]*)\}/g
      )
    ].map(([, cue, body]) => {
      const colorToken = body!.match(
        /color:\s*var\(--(color-cue-[\w-]+)\)/
      )?.[1];
      return [cue!, colorToken] as const;
    })
  );

const themeCueAliases = () =>
  new Map(
    [
      ...block('@theme inline {').matchAll(
        /--(color-cue-[\w-]+):\s*var\(--(cue-[\w-]+)\)/g
      )
    ].map(([, alias, token]) => [alias!, token!] as const)
  );

const luminance = (color: readonly number[]) => {
  const [red, green, blue] = linearSrgb(color);
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
};

const contrast = (first: readonly number[], second: readonly number[]) => {
  const [light, dark] = [luminance(first), luminance(second)].sort(
    (x, y) => y - x
  );
  return (light! + 0.05) / (dark! + 0.05);
};

test('linear sRGB conversion matches known colors', () => {
  expect(luminance([1, 0, 0])).toBeCloseTo(1, 3);
  expect(luminance([0, 0, 0])).toBeCloseTo(0, 6);
  expect(contrast([1, 0, 0], [0, 0, 0])).toBeCloseTo(21, 2);
  expect(linearSrgb([0.6279554, 0.2576833, 29.2338851])).toEqual([
    expect.closeTo(1, 4),
    expect.closeTo(0, 4),
    expect.closeTo(0, 4)
  ]);
  expect(hexSrgb([1, 0, 0])).toBe('#ffffff');
  expect(hexSrgb([0, 0, 0])).toBe('#000000');
});

test('app.html and manifest theme colors match light and dark --background', () => {
  const lightBg = hexSrgb(tokens(block(':root {')).get('background')!);
  const darkBg = hexSrgb(
    tokens(block('@media (prefers-color-scheme: dark) {')).get('background')!
  );
  expect(themeColorMeta('light')).toBe(lightBg);
  expect(themeColorMeta('dark')).toBe(darkBg);
  expect(manifest.background_color).toBe(lightBg);
  expect(manifest.theme_color).toBe(lightBg);
});

test('every declared cue maps to a themed --cue-* token in both modes with no unused cue tokens', () => {
  const rules = cueRules();
  const aliases = themeCueAliases();
  const light = tokens(block(':root {'));
  const dark = tokens(block('@media (prefers-color-scheme: dark) {'));

  expect([...rules.keys()].sort()).toEqual([...cues].sort());

  const referenced = new Set<string>();
  for (const cue of cues) {
    const colorToken = rules.get(cue);
    expect(colorToken, `${cue} CSS color token`).toBeDefined();
    const cueToken = aliases.get(colorToken!);
    expect(cueToken, `${colorToken} @theme inline alias`).toBeDefined();
    expect(light.has(cueToken!), `${cueToken} in light mode`).toBe(true);
    expect(dark.has(cueToken!), `${cueToken} in dark mode`).toBe(true);
    referenced.add(cueToken!);
  }

  const expectedTokens = [...referenced].sort();
  expect([...aliases.values()].sort()).toEqual(expectedTokens);
  expect(
    [...light.keys()].filter((name) => name.startsWith('cue-')).sort()
  ).toEqual(expectedTokens);
  expect(
    [...dark.keys()].filter((name) => name.startsWith('cue-')).sort()
  ).toEqual(expectedTokens);
});

test.each([
  ['light', ':root {'],
  ['dark', '@media (prefers-color-scheme: dark) {']
])(
  'every cue and line-number color in %s mode is in sRGB and reaches WCAG AA on the background',
  (_, opening) => {
    const theme = tokens(block(opening));
    const background = theme.get('background')!;
    const colors = [...theme].filter(
      ([name]) => name.startsWith('cue-') || name === 'line-number'
    );
    expect(colors.some(([name]) => name === 'line-number')).toBe(true);
    expect(colors.some(([name]) => name.startsWith('cue-'))).toBe(true);
    for (const [name, color] of colors) {
      for (const channel of linearSrgb(color))
        expect(channel, name).toBeWithin(-0.001, 1.001);
      expect(contrast(color, background), name).toBeGreaterThanOrEqual(AA);
    }
    const guide = theme.get('guide')!;
    for (const channel of linearSrgb(guide))
      expect(channel, 'guide').toBeWithin(-0.001, 1.001);
  }
);

const TEXT_ON_SURFACE = [
  ['foreground', 'background'],
  ['muted-foreground', 'background'],
  ['destructive', 'background'],
  ['card-foreground', 'card'],
  ['popover-foreground', 'popover'],
  ['muted-foreground', 'muted'],
  ['muted-foreground', 'popover'],
  ['primary-foreground', 'primary'],
  ['secondary-foreground', 'secondary'],
  ['accent-foreground', 'accent'],
  ['selected-foreground', 'selected'],
  ['sidebar-foreground', 'sidebar'],
  ['sidebar-primary-foreground', 'sidebar-primary'],
  ['sidebar-accent-foreground', 'sidebar-accent']
] as const;

test.each([
  ['light', ':root {'],
  ['dark', '@media (prefers-color-scheme: dark) {']
])(
  'every text token in %s mode reaches WCAG AA on its surface',
  (_, opening) => {
    const theme = tokens(block(opening));
    for (const [text, surface] of TEXT_ON_SURFACE)
      expect(
        contrast(theme.get(text)!, theme.get(surface)!),
        `${text} on ${surface}`
      ).toBeGreaterThanOrEqual(AA);
  }
);

test.each([
  ['light', ':root {'],
  ['dark', '@media (prefers-color-scheme: dark) {']
])(
  'the selected option in %s mode stands 3:1 apart from the dialog',
  (_, opening) => {
    const theme = tokens(block(opening));
    expect(
      contrast(theme.get('selected')!, theme.get('popover')!)
    ).toBeGreaterThanOrEqual(3);
  }
);
