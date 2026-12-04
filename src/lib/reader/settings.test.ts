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
    parseSettings({ size: 'xl', spacing: 'huge', font: 'serif', colors: 'no' })
  ).toEqual({ ...defaultSettings, size: 'xl', font: 'serif' });
  expect(parseSettings('nonsense')).toEqual(defaultSettings);
});

test('saved settings load back', () => {
  const stored = new Map<string, string>();
  useStorage(() => ({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => void stored.set(key, value)
  }));
  const chosen = { ...defaultSettings, width: 'wide', colors: false } as const;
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

test('settings saved before Geist Mono read in Geist Mono and keep the other choices', () => {
  storageWith({
    'clausewise:reader-settings': JSON.stringify({
      size: 'xl',
      spacing: 'loose',
      width: 'wide',
      font: 'sans',
      colors: false
    })
  });
  expect(loadSettings()).toEqual({
    size: 'xl',
    spacing: 'loose',
    width: 'wide',
    font: 'mono',
    colors: false
  });
});

test('a serif font chosen before Geist Mono stays the serif font', () => {
  storageWith({
    'clausewise:reader-settings': JSON.stringify({
      ...defaultSettings,
      font: 'serif'
    })
  });
  expect(loadSettings().font).toBe('serif');
});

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
