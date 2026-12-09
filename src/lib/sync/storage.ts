export interface SafeStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

const DEVICE_ID_KEY = 'clausewise:device-id';

export const createSafeStorage = (
  backing: () => Storage | undefined = () =>
    typeof localStorage === 'undefined' ? undefined : localStorage
): SafeStorage => {
  const pendingWrites = new Map<string, string>();
  const pendingRemovals = new Set<string>();
  return {
    getItem: (key) => {
      if (pendingRemovals.has(key)) return null;
      if (pendingWrites.has(key)) return pendingWrites.get(key) ?? null;
      try {
        const storage = backing();
        if (storage !== undefined) return storage.getItem(key);
      } catch {
        // Browser storage is blocked and there is no pending fallback value.
      }
      return null;
    },
    setItem: (key, value) => {
      try {
        const storage = backing();
        if (storage !== undefined) {
          storage.setItem(key, value);
          pendingWrites.delete(key);
          pendingRemovals.delete(key);
          return;
        }
      } catch {
        // Fall through to in-memory fallback when browser storage throws.
      }
      pendingRemovals.delete(key);
      pendingWrites.set(key, value);
    },
    removeItem: (key) => {
      try {
        const storage = backing();
        if (storage !== undefined) {
          storage.removeItem(key);
          pendingWrites.delete(key);
          pendingRemovals.delete(key);
          return;
        }
      } catch {
        // Fall through to in-memory fallback when browser storage throws.
      }
      pendingWrites.delete(key);
      pendingRemovals.add(key);
    }
  };
};

export const getOrCreateDeviceId = (
  storage: SafeStorage = createSafeStorage()
): string => {
  const existing = storage.getItem(DEVICE_ID_KEY);
  if (existing !== null && existing !== '') return existing;
  const created = crypto.randomUUID();
  storage.setItem(DEVICE_ID_KEY, created);
  return created;
};
