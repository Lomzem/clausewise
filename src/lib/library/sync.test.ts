import { afterEach, expect, test } from 'bun:test';
import { openLibraryChannel } from './sync';

const originalChannel = Object.getOwnPropertyDescriptor(
  globalThis,
  'BroadcastChannel'
);

afterEach(() => {
  if (originalChannel) {
    Object.defineProperty(globalThis, 'BroadcastChannel', originalChannel);
  } else {
    Reflect.deleteProperty(globalThis, 'BroadcastChannel');
  }
});

test('library channel notifies other tabs without echoing to itself', () => {
  const peers = new Map<string, Set<FakeChannel>>();
  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    closed = false;
    constructor(readonly name: string) {
      let group = peers.get(name);
      if (group === undefined) {
        group = new Set();
        peers.set(name, group);
      }
      group.add(this);
    }
    postMessage(data: unknown) {
      for (const peer of peers.get(this.name) ?? []) {
        if (peer !== this && !peer.closed) {
          peer.onmessage?.({ data } as MessageEvent);
        }
      }
    }
    close() {
      this.closed = true;
      peers.get(this.name)?.delete(this);
    }
  }

  Object.defineProperty(globalThis, 'BroadcastChannel', {
    configurable: true,
    value: FakeChannel
  });

  let firstCalls = 0;
  let secondCalls = 0;
  const first = openLibraryChannel(() => {
    firstCalls += 1;
  });
  const second = openLibraryChannel(() => {
    secondCalls += 1;
  });

  first.notify();
  expect(firstCalls).toBe(0);
  expect(secondCalls).toBe(1);

  second.close();
  first.notify();
  expect(secondCalls).toBe(1);
  first.close();
});

test('library channel degrades cleanly when BroadcastChannel is missing or throws', () => {
  Object.defineProperty(globalThis, 'BroadcastChannel', {
    configurable: true,
    value: undefined
  });
  const missing = openLibraryChannel(() => {});
  expect(() => missing.notify()).not.toThrow();
  expect(() => missing.close()).not.toThrow();

  Object.defineProperty(globalThis, 'BroadcastChannel', {
    configurable: true,
    value: class {
      constructor() {
        throw new DOMException('Blocked', 'SecurityError');
      }
    }
  });
  const blocked = openLibraryChannel(() => {});
  expect(() => blocked.notify()).not.toThrow();
  expect(() => blocked.close()).not.toThrow();
});
