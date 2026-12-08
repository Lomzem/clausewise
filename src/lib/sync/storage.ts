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
  const memory = new Map<string, string>();
  return {
    getItem: (key) => {
      try {
        const storage = backing();
        if (storage !== undefined) {
          const found = storage.getItem(key);
          if (found !== null) return found;
        }
      } catch {
        // Fall through to in-memory storage when browser storage is blocked.
      }
      return memory.get(key) ?? null;
    },
    setItem: (key, value) => {
      memory.set(key, value);
      try {
        backing()?.setItem(key, value);
      } catch {
        // Keep in-memory copy when browser storage throws.
      }
    },
    removeItem: (key) => {
      memory.delete(key);
      try {
        backing()?.removeItem(key);
      } catch {
        // Ignore storage errors on removal.
      }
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
