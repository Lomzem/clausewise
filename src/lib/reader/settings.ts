export const textSizes = ['base', 'lg', 'xl', '2xl', '3xl'] as const;
export const lineSpacings = ['tight', 'normal', 'loose'] as const;
export const columnWidths = ['narrow', 'medium', 'wide'] as const;
export const fonts = ['mono', 'sans', 'serif'] as const;

export type TextSize = (typeof textSizes)[number];
export type LineSpacing = (typeof lineSpacings)[number];
export type ColumnWidth = (typeof columnWidths)[number];
export type Font = (typeof fonts)[number];

export type Settings = {
  readonly size: TextSize;
  readonly spacing: LineSpacing;
  readonly width: ColumnWidth;
  readonly font: Font;
  readonly colors: boolean;
  readonly numbers: boolean;
};

export const defaultSettings: Settings = {
  size: 'lg',
  spacing: 'normal',
  width: 'medium',
  font: 'mono',
  colors: true,
  numbers: true
};

const STORAGE_KEY = 'clausewise:reader-settings:2';
const BEFORE_MONO_KEY = 'clausewise:reader-settings';

export const member = <T extends string>(
  options: readonly T[],
  value: unknown
): T | undefined => options.find((option) => option === value);

const oneOf = <T extends string>(
  options: readonly T[],
  value: unknown,
  fallback: T
): T => member(options, value) ?? fallback;

export const parseSettings = (raw: unknown): Settings => {
  const fields =
    typeof raw === 'object' && raw !== null
      ? (raw as Partial<Record<keyof Settings, unknown>>)
      : {};
  return {
    size: oneOf(textSizes, fields.size, defaultSettings.size),
    spacing: oneOf(lineSpacings, fields.spacing, defaultSettings.spacing),
    width: oneOf(columnWidths, fields.width, defaultSettings.width),
    font: oneOf(fonts, fields.font, defaultSettings.font),
    colors:
      typeof fields.colors === 'boolean'
        ? fields.colors
        : defaultSettings.colors,
    numbers:
      typeof fields.numbers === 'boolean'
        ? fields.numbers
        : defaultSettings.numbers
  };
};

const beforeMono = (stored: string) => {
  const settings = parseSettings(JSON.parse(stored));
  return settings.font === 'sans'
    ? { ...settings, font: defaultSettings.font }
    : settings;
};

export const loadSettings = (): Settings => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) return parseSettings(JSON.parse(stored));
    const earlier = localStorage.getItem(BEFORE_MONO_KEY);
    return earlier === null ? defaultSettings : beforeMono(earlier);
  } catch {
    return defaultSettings;
  }
};

export const isDefault = (settings: Settings): boolean =>
  (Object.keys(defaultSettings) as (keyof Settings)[]).every(
    (field) => settings[field] === defaultSettings[field]
  );

export const saveSettings = (settings: Settings): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    return;
  }
};

export const textSizeLabels: Readonly<Record<TextSize, string>> = {
  base: '16 px',
  lg: '18 px',
  xl: '20 px',
  '2xl': '24 px',
  '3xl': '30 px'
};

export const stepSize = (size: TextSize, step: -1 | 1): TextSize =>
  textSizes[textSizes.indexOf(size) + step] ?? size;
