import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { DocKey } from '#lib/library/key.js';
import {
  clearClosedCheckpoint,
  forgetCheckpoint,
  forgetClosedCheckpoint,
  markCheckpointClosed,
  readCheckpoint,
  READING_CHECKPOINT_KEY,
  saveCheckpoint
} from './checkpoint';

const originalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  'sessionStorage'
);

const installMemoryStorage = () => {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    }
  };
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: storage
  });
  return map;
};

const installBlockedStorage = () => {
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() {
      throw new DOMException('Storage is blocked.', 'SecurityError');
    }
  });
};

const KEY_A = 'text:doc-a' as DocKey;
const KEY_B = 'text:doc-b' as DocKey;

beforeEach(() => {
  installMemoryStorage();
});

afterEach(() => {
  if (originalStorage) {
    Object.defineProperty(globalThis, 'sessionStorage', originalStorage);
  } else {
    Reflect.deleteProperty(globalThis, 'sessionStorage');
  }
});

test('a closed checkpoint stays in storage until settled but is never resumed', () => {
  saveCheckpoint(KEY_A, 'id-1', { index: 3, offset: 12 }, 0.4);
  expect(readCheckpoint()).toEqual({
    key: KEY_A,
    id: 'id-1',
    place: { index: 3, offset: 12 },
    read: 0.4
  });

  markCheckpointClosed(KEY_A, 'id-1');
  expect(sessionStorage.getItem(READING_CHECKPOINT_KEY)).not.toBeNull();
  expect(readCheckpoint()).toBeUndefined();

  forgetClosedCheckpoint(KEY_A, 'id-1');
  expect(sessionStorage.getItem(READING_CHECKPOINT_KEY)).toBeNull();
});

test('settling a closed checkpoint does not remove a reopened or different document checkpoint', () => {
  saveCheckpoint(KEY_A, 'id-1', { index: 2, offset: 4 }, 0.25);
  markCheckpointClosed(KEY_A, 'id-1');

  saveCheckpoint(KEY_A, 'id-1', { index: 2, offset: 4 }, 0.25);
  forgetClosedCheckpoint(KEY_A, 'id-1');
  expect(readCheckpoint()).toEqual({
    key: KEY_A,
    id: 'id-1',
    place: { index: 2, offset: 4 },
    read: 0.25
  });

  markCheckpointClosed(KEY_A, 'id-1');
  saveCheckpoint(KEY_B, 'id-2', { index: 0, offset: 0 }, 0);
  forgetClosedCheckpoint(KEY_A, 'id-1');
  expect(readCheckpoint()).toEqual({
    key: KEY_B,
    id: 'id-2',
    place: { index: 0, offset: 0 },
    read: 0
  });
});

test('startup cleanup clears only a stale closed checkpoint', () => {
  saveCheckpoint(KEY_A, 'id-1', { index: 1, offset: 0 }, 0.1);
  clearClosedCheckpoint();
  expect(readCheckpoint()).toEqual({
    key: KEY_A,
    id: 'id-1',
    place: { index: 1, offset: 0 },
    read: 0.1
  });

  markCheckpointClosed(KEY_A, 'id-1');
  clearClosedCheckpoint();
  expect(sessionStorage.getItem(READING_CHECKPOINT_KEY)).toBeNull();
});

test('corrupt or blocked sessionStorage never throws', () => {
  sessionStorage.setItem(READING_CHECKPOINT_KEY, '{bad-json');
  expect(readCheckpoint()).toBeUndefined();
  expect(() => markCheckpointClosed(KEY_A, 'id-1')).not.toThrow();
  expect(() => forgetClosedCheckpoint(KEY_A, 'id-1')).not.toThrow();
  expect(() => clearClosedCheckpoint()).not.toThrow();

  installBlockedStorage();
  expect(() =>
    saveCheckpoint(KEY_A, 'id-1', { index: 0, offset: 0 })
  ).not.toThrow();
  expect(readCheckpoint()).toBeUndefined();
  expect(() => markCheckpointClosed(KEY_A, 'id-1')).not.toThrow();
  expect(() => forgetCheckpoint()).not.toThrow();
  expect(() => forgetClosedCheckpoint(KEY_A, 'id-1')).not.toThrow();
  expect(() => clearClosedCheckpoint()).not.toThrow();
});
