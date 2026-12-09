import fs from 'node:fs';
import path from 'node:path';
import type {
  PossiblyExtendedCacheStore,
  SignalDataSet,
  SignalDataTypeMap,
  SignalKeyStore,
} from '@whiskeysockets/baileys';

const MISSING_KEY = Symbol('MISSING_KEY');
const DEFAULT_MAX_CACHE_ENTRIES = 40000;
const FLUSH_DEBOUNCE_MS = 250;
const WRITE_BATCH_SIZE = 16;
const READ_CHUNK_SIZE = 64;

interface DirtyEntry {
  type: keyof SignalDataTypeMap;
  id: string;
  value: unknown; // null => delete
}

export interface FastSignalKeyStoreHandle {
  keys: SignalKeyStore;
  flush: () => Promise<void>;
  destroy: () => void;
}

export function createFastSignalKeyStore(
  baseKeys: SignalKeyStore,
  maxEntries = DEFAULT_MAX_CACHE_ENTRIES
): FastSignalKeyStoreHandle {
  const cache = new Map<string, unknown>();
  const dirty = new Map<string, DirtyEntry>();
  let flushTimer: NodeJS.Timeout | null = null;
  let flushChain: Promise<void> = Promise.resolve();
  let destroyed = false;

  const makeKey = (type: string, id: string): string => `${type}\0${id}`;

  const setCacheEntry = (key: string, value: unknown): void => {
    if (cache.has(key)) {
      cache.delete(key);
    }
    cache.set(key, value);
    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (!oldestKey) break;
      cache.delete(oldestKey);
    }
  };

  const runFlush = async (): Promise<void> => {
    while (dirty.size > 0) {
      const batchEntries = Array.from(dirty.entries());
      dirty.clear();

      for (let i = 0; i < batchEntries.length; i += WRITE_BATCH_SIZE) {
        const chunk = batchEntries.slice(i, i + WRITE_BATCH_SIZE);
        const grouped: Record<string, Record<string, unknown>> = {};
        for (const [, entry] of chunk) {
          if (!grouped[entry.type]) {
            grouped[entry.type] = {};
          }
          grouped[entry.type][entry.id] = entry.value;
        }
        try {
          await baseKeys.set(grouped as SignalDataSet);
        } catch (batchErr) {
          console.warn(
            '[fastSignalStore] Falha no flush em lote, salvando chaves individualmente:',
            (batchErr as Error)?.message || batchErr
          );
          for (const [, entry] of chunk) {
            try {
              await baseKeys.set({
                [entry.type]: {
                  [entry.id]: entry.value,
                },
              } as SignalDataSet);
            } catch (singleErr) {
              console.warn(
                `[fastSignalStore] Falha ao persistir chave ${entry.type}:${entry.id}:`,
                (singleErr as Error)?.message || singleErr
              );
            }
          }
        }
        if (i + WRITE_BATCH_SIZE < batchEntries.length) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    }
  };

  const flush = (): Promise<void> => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (dirty.size === 0) return flushChain;
    flushChain = flushChain.then(runFlush, runFlush);
    return flushChain;
  };

  const scheduleFlush = (): void => {
    if (destroyed || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush().catch(() => {});
    }, FLUSH_DEBOUNCE_MS);
    flushTimer.unref();
  };

  const keys: SignalKeyStore = {
    async get<T extends keyof SignalDataTypeMap>(
      type: T,
      ids: string[]
    ): Promise<{ [id: string]: SignalDataTypeMap[T] }> {
      const result: { [id: string]: SignalDataTypeMap[T] } = {};
      const misses: string[] = [];

      for (const id of ids) {
        const k = makeKey(type, id);
        if (dirty.has(k)) {
          const pendingVal = dirty.get(k)!.value;
          if (pendingVal !== null && pendingVal !== undefined) {
            result[id] = pendingVal as SignalDataTypeMap[T];
          }
          continue;
        }
        if (cache.has(k)) {
          const cached = cache.get(k);
          // Refresh LRU position
          cache.delete(k);
          cache.set(k, cached);
          if (cached !== MISSING_KEY && cached !== null && cached !== undefined) {
            result[id] = cached as SignalDataTypeMap[T];
          }
          continue;
        }
        misses.push(id);
      }

      if (misses.length > 0) {
        // Chunk reads to prevent EMFILE when a 1k+ member group warms up at once
        for (let i = 0; i < misses.length; i += READ_CHUNK_SIZE) {
          const chunk = misses.slice(i, i + READ_CHUNK_SIZE);
          let loaded: { [id: string]: SignalDataTypeMap[T] } = {};
          try {
            loaded = await baseKeys.get(type, chunk);
          } catch (chunkErr) {
            // If one corrupt/truncated auth file poisons the chunk, read individually and skip only the broken key
            console.warn(`[fastSignalStore] Falha ao ler bloco ${type}, recuperando chaves individuais:`, (chunkErr as Error)?.message || chunkErr);
            for (const singleId of chunk) {
              try {
                const single = await baseKeys.get(type, [singleId]);
                if (single[singleId] !== undefined) {
                  loaded[singleId] = single[singleId];
                }
              } catch (singleErr) {
                console.warn(`[fastSignalStore] Ignorando chave corrompida ${type}:${singleId}:`, (singleErr as Error)?.message || singleErr);
                setCacheEntry(makeKey(type, singleId), MISSING_KEY);
              }
            }
          }
          for (const id of chunk) {
            const k = makeKey(type, id);
            // Respect newer concurrent in-memory writes
            if (dirty.has(k)) {
              const pendingVal = dirty.get(k)!.value;
              if (pendingVal !== null && pendingVal !== undefined) {
                result[id] = pendingVal as SignalDataTypeMap[T];
              }
              continue;
            }
            const val = loaded[id];
            const isEmptyBinaryOrText =
              (typeof val === 'string' && val.trim().length === 0) ||
              (val instanceof Uint8Array && val.byteLength === 0);
            if (val !== null && val !== undefined && !isEmptyBinaryOrText) {
              setCacheEntry(k, val);
              result[id] = val;
            } else {
              setCacheEntry(k, MISSING_KEY);
            }
          }
        }
      }

      return result;
    },

    set(data: SignalDataSet): void {
      let hasMutations = false;
      for (const typeKey of Object.keys(data) as Array<keyof SignalDataTypeMap>) {
        const bucket = data[typeKey];
        if (!bucket) continue;
        for (const id of Object.keys(bucket)) {
          const val = bucket[id];
          const k = makeKey(typeKey, id);
          if (val === null || val === undefined) {
            setCacheEntry(k, MISSING_KEY);
            dirty.set(k, { type: typeKey, id, value: null });
          } else {
            setCacheEntry(k, val);
            dirty.set(k, { type: typeKey, id, value: val });
          }
          hasMutations = true;
        }
      }
      if (hasMutations) {
        scheduleFlush();
      }
    },

    async clear(): Promise<void> {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      dirty.clear();
      cache.clear();
      await flushChain.catch(() => {});
      await baseKeys.clear?.();
    },

    ...(baseKeys.list
      ? {
          list: async function* <T extends keyof SignalDataTypeMap>(type: T) {
            await flush();
            yield* baseKeys.list!(type);
          },
        }
      : {}),

    ...(baseKeys.listIds
      ? {
          listIds: async function* <T extends keyof SignalDataTypeMap>(type: T) {
            await flush();
            yield* baseKeys.listIds!(type);
          },
        }
      : {}),
  };

  return {
    keys,
    flush,
    destroy: () => {
      destroyed = true;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    },
  };
}

export interface PersistentUserDevicesCache extends PossiblyExtendedCacheStore {
  flush: () => void;
  reload: () => void;
  resetMisses: () => void;
}

export function createFastUserDevicesCache(
  persistPath?: string,
  ttlMs = 12 * 60 * 60 * 1000,
  maxEntries = 15000
): PersistentUserDevicesCache {
  const store = new Map<string, { value: unknown; expiresAt: number }>();
  const missCounts = new Map<string, number>();
  let saveTimer: NodeJS.Timeout | null = null;
  let dirty = false;

  const loadFromDisk = (): void => {
    if (!persistPath || !fs.existsSync(persistPath)) return;
    try {
      const raw = fs.readFileSync(persistPath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, { value: unknown; expiresAt: number }>;
      if (!parsed || typeof parsed !== 'object') return;
      const now = Date.now();
      for (const [k, entry] of Object.entries(parsed)) {
        if (entry && Array.isArray(entry.value) && entry.expiresAt > now) {
          store.set(k, entry);
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  };

  const flushToDisk = (): void => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!persistPath || !dirty) return;
    dirty = false;
    try {
      const dir = path.dirname(persistPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const now = Date.now();
      const serializable: Record<string, { value: unknown; expiresAt: number }> = {};
      for (const [k, entry] of store.entries()) {
        if (entry.expiresAt > now && Array.isArray(entry.value) && entry.value.length > 0) {
          serializable[k] = entry;
        }
      }
      const tmpPath = `${persistPath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(serializable), 'utf-8');
      fs.renameSync(tmpPath, persistPath);
    } catch {
      // Ignore non-fatal cache persist error
    }
  };

  const scheduleSave = (): void => {
    if (!persistPath || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flushToDisk();
    }, 600);
    saveTimer.unref();
  };

  loadFromDisk();

  const readValid = <T>(key: string): T | undefined => {
    const entry = store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      store.delete(key);
      return undefined;
    }
    store.delete(key);
    store.set(key, entry);
    return entry.value as T;
  };

  const writeEntry = <T>(key: string, value: T, customTtlMs = ttlMs): void => {
    missCounts.delete(key);
    if (store.has(key)) store.delete(key);
    store.set(key, { value, expiresAt: Date.now() + customTtlMs });
    while (store.size > maxEntries) {
      const oldestKey = store.keys().next().value;
      if (!oldestKey) break;
      store.delete(oldestKey);
    }
    if (Array.isArray(value) && value.length > 0) {
      dirty = true;
      scheduleSave();
    }
  };

  return {
    get<T>(key: string): T | undefined {
      return readValid<T>(key);
    },
    set<T>(key: string, value: T): void {
      writeEntry(key, value);
    },
    del(key: string): void {
      missCounts.delete(key);
      if (store.delete(key)) {
        dirty = true;
        scheduleSave();
      }
    },
    flushAll(): void {
      store.clear();
      missCounts.clear();
      dirty = false;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (persistPath && fs.existsSync(persistPath)) {
        try {
          fs.unlinkSync(persistPath);
        } catch {
          // Ignore
        }
      }
    },
    async mget<T>(keys: string[]): Promise<Record<string, T | undefined>> {
      const out: Record<string, T | undefined> = {};
      for (const k of keys) {
        const hit = readValid<T>(k);
        if (hit !== undefined) {
          out[k] = hit;
          continue;
        }
        // Negative-cache accounts that repeatedly returned 0 devices across 2+ USync queries
        const prevMiss = missCounts.get(k) || 0;
        if (prevMiss >= 2) {
          const emptyArr = [] as unknown as T;
          writeEntry(k, emptyArr, 15 * 60 * 1000);
          out[k] = emptyArr;
        } else {
          missCounts.set(k, prevMiss + 1);
          out[k] = undefined;
        }
      }
      return out;
    },
    mset<T>(entries: { key: string; value: T }[]): void {
      for (const { key, value } of entries) {
        writeEntry(key, value);
      }
    },
    mdel(keys: string[]): void {
      let deleted = false;
      for (const k of keys) {
        missCounts.delete(k);
        if (store.delete(k)) deleted = true;
      }
      if (deleted) {
        dirty = true;
        scheduleSave();
      }
    },
    flush: flushToDisk,
    reload: () => {
      store.clear();
      missCounts.clear();
      loadFromDisk();
    },
    resetMisses: () => {
      missCounts.clear();
    },
    close(): void {
      flushToDisk();
    },
  };
}

