export const textSizes = ['base', 'lg', 'xl', '2xl', '3xl'] as const;
export const lineSpacings = ['tight', 'normal', 'loose'] as const;
export const columnWidths = ['narrow', 'medium', 'wide'] as const;
export const fonts = ['sans', 'serif'] as const;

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
};

export const defaultSettings: Settings = {
  size: 'lg',
  spacing: 'normal',
  width: 'medium',
  font: 'sans',
  colors: true
};

const STORAGE_KEY = 'clausewise:reader-settings';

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
        : defaultSettings.colors
  };
};

export const loadSettings = (): Settings => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return parseSettings(stored === null ? null : JSON.parse(stored));
  } catch {
    return defaultSettings;
  }
};

export const saveSettings = (settings: Settings): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    return;
  }
};

export const stepSize = (size: TextSize, step: -1 | 1): TextSize =>
  textSizes[textSizes.indexOf(size) + step] ?? size;
