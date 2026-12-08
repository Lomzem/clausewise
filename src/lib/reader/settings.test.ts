import { afterEach, expect, test } from 'bun:test';
import {
  defaultSettings,
  loadSettings,
  parseSettings,
  saveSettings,
  stepSize
} from './settings';

const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

const useStorage = (storage: () => Partial<Storage>) =>
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get: storage
  });

afterEach(() => {
  if (realStorage)
    Object.defineProperty(globalThis, 'localStorage', realStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

test('keeps valid fields and replaces each invalid one with its default', () => {
  expect(
    parseSettings({
      size: 'xl',
      spacing: 'huge',
      font: 'serif',
      colors: 'no',
      numbers: 1
    })
  ).toEqual({ ...defaultSettings, size: 'xl', font: 'serif' });
  expect(parseSettings('nonsense')).toEqual(defaultSettings);
});

test('saved settings load back', () => {
  const stored = new Map<string, string>();
  useStorage(() => ({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value)
  }));
  const chosen = {
    ...defaultSettings,
    width: 'wide',
    colors: false,
    numbers: false
  } as const;
  saveSettings(chosen);
  expect(loadSettings()).toEqual(chosen);
});

test('storage that throws gives the defaults and drops saves', () => {
  useStorage(() => {
    throw new DOMException('Storage is blocked.', 'SecurityError');
  });
  expect(loadSettings()).toEqual(defaultSettings);
  expect(() => saveSettings(defaultSettings)).not.toThrow();
});

test('corrupt saved settings give the defaults', () => {
  useStorage(() => ({ getItem: () => '{not json' }));
  expect(loadSettings()).toEqual(defaultSettings);
});

test('text size steps stop at the smallest and largest sizes', () => {
  expect(stepSize('lg', 1)).toBe('xl');
  expect(stepSize('lg', -1)).toBe('base');
  expect(stepSize('base', -1)).toBe('base');
  expect(stepSize('3xl', 1)).toBe('3xl');
});

const storageWith = (entries: Record<string, string>) => {
  const stored = new Map(Object.entries(entries));
  useStorage(() => ({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value)
  }));
};

test.each([
  ['Geist, the old default,', 'sans', 'mono'],
  ['Literata', 'serif', 'serif']
] as const)(
  '%s saved before Geist Mono (%s) loads as %s and keeps the other choices',
  (_, before, after) => {
    const kept = {
      size: 'xl',
      spacing: 'loose',
      width: 'wide',
      colors: false
    } as const;
    storageWith({
      'clausewise:reader-settings': JSON.stringify({ ...kept, font: before })
    });
    expect(loadSettings()).toEqual({ ...kept, font: after, numbers: true });
  }
);

test('Geist chosen after the move stays Geist', () => {
  storageWith({
    'clausewise:reader-settings': JSON.stringify({
      ...defaultSettings,
      font: 'sans'
    })
  });
  saveSettings({ ...defaultSettings, font: 'sans' });
  expect(loadSettings().font).toBe('sans');
});
