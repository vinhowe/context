// Safe localStorage string & JSON helpers that never throw in restricted/quota-full contexts.

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function defaultLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readStorage(key: string, storage: StorageLike | null = defaultLocalStorage()): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorage(key: string, value: string, storage: StorageLike | null = defaultLocalStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorage(key: string, storage: StorageLike | null = defaultLocalStorage()): void {
  try {
    storage?.removeItem?.(key);
  } catch {
    // Storage unavailable.
  }
}

export function readStorageJson(key: string, storage: StorageLike | null = defaultLocalStorage()): unknown {
  const raw = readStorage(key, storage);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export function writeStorageJson(
  key: string,
  value: unknown,
  storage: StorageLike | null = defaultLocalStorage(),
): boolean {
  try {
    return writeStorage(key, JSON.stringify(value), storage);
  } catch {
    return false;
  }
}
