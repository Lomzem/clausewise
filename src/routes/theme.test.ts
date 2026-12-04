import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('layout.css', import.meta.url), 'utf8');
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
});

test.each([
  ['light', ':root {'],
  ['dark', '@media (prefers-color-scheme: dark) {']
])(
  'every part-of-speech color in %s mode is in sRGB and reaches WCAG AA on the background',
  (_, opening) => {
    const theme = tokens(block(opening));
    const background = theme.get('background')!;
    const colors = [...theme].filter(([name]) => name.startsWith('pos-'));
    expect(colors.map(([name]) => name).sort()).toEqual([
      'pos-adjective',
      'pos-adverb',
      'pos-function',
      'pos-negation',
      'pos-noun',
      'pos-verb'
    ]);
    for (const [name, color] of colors) {
      for (const channel of linearSrgb(color))
        expect(channel, name).toBeWithin(-0.001, 1.001);
      expect(contrast(color, background), name).toBeGreaterThanOrEqual(AA);
    }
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
  'the selected option in %s mode stands 3:1 apart from the sheet',
  (_, opening) => {
    const theme = tokens(block(opening));
    expect(
      contrast(theme.get('selected')!, theme.get('popover')!)
    ).toBeGreaterThanOrEqual(3);
  }
);
