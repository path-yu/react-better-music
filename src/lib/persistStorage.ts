import type { PersistStorage, StorageValue } from 'zustand/middleware'

const WRITE_DELAY = 800

function attachFlushHooks(flush: () => void) {
  if (typeof window === 'undefined') return
  window.addEventListener('pagehide', flush)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush()
    })
  }
}

function shallowEqualState(a: unknown, b: unknown) {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => Object.is(left[key], right[key]))
}

/**
 * JSON storage for Zustand persist that only touches localStorage when the
 * persisted slice actually changed, and coalesces bursts into a single write.
 * The player updates currentTime several times per second; serialising and
 * writing the whole queue on every update stalled the main thread.
 */
export function createCoalescedStorage<S>(delay = WRITE_DELAY): PersistStorage<S> {
  let last: StorageValue<S> | null = null
  let pending: { name: string; value: StorageValue<S> } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let warned = false

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (!pending) return
    const { name, value } = pending
    pending = null
    try {
      localStorage.setItem(name, JSON.stringify(value))
      last = value
    } catch (error) {
      if (!warned) {
        warned = true
        console.warn('[persist] failed to write state', error)
      }
    }
  }

  const storage: PersistStorage<S> = {
    getItem: (name) => {
      try {
        const raw = localStorage.getItem(name)
        if (!raw) return null
        const value = JSON.parse(raw) as StorageValue<S>
        last = value
        return value
      } catch {
        return null
      }
    },
    setItem: (name, value) => {
      if (last && shallowEqualState(last.state, value.state)) {
        // The persisted slice did not change; drop any superseded write.
        pending = null
        return
      }
      pending = { name, value }
      if (timer === null) timer = setTimeout(flush, delay)
    },
    removeItem: (name) => {
      pending = null
      last = null
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      try {
        localStorage.removeItem(name)
      } catch {
        // storage may be unavailable
      }
    },
  }

  // A pending write must not be lost when the window is closed or hidden.
  attachFlushHooks(flush)

  return storage
}


/* --------------------------- IndexedDB persistence --------------------------- */

const IDB_NAME = 'react-music-persist'
const IDB_STORE = 'kv'
const IDB_VERSION = 1

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE)
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    dbPromise.catch(() => {
      dbPromise = null
    })
  }
  return dbPromise
}

function readRecord<T>(key: string): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const transaction = db.transaction(IDB_STORE, 'readonly')
        const request = transaction.objectStore(IDB_STORE).get(key)
        request.onsuccess = () => resolve(request.result as T | undefined)
        request.onerror = () => reject(request.error)
      }),
  )
}

function writeRecord(key: string, value: unknown): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(IDB_STORE, 'readwrite')
        transaction.objectStore(IDB_STORE).put(value, key)
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('IndexedDB write aborted'))
      }),
  )
}

function removeRecord(key: string): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(IDB_STORE, 'readwrite')
        transaction.objectStore(IDB_STORE).delete(key)
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () =>
          reject(transaction.error ?? new Error('IndexedDB delete aborted'))
      }),
  )
}

/**
 * Zustand persist storage backed by IndexedDB.
 *
 * A queue can hold several thousand songs. localStorage's ~5MB JSON quota was
 * what forced the old 1000-song window (and made a 1356-song playlist restore
 * as 1000 songs). IndexedDB stores the structured-cloned state directly — no
 * JSON.stringify and no quota cliff — so the complete queue is kept between
 * launches. Writes stay coalesced so progress/index updates never block the
 * main thread, and a legacy localStorage payload is migrated once and removed.
 */
export function createIndexedDbStorage<S>(delay = WRITE_DELAY): PersistStorage<S> {
  if (typeof indexedDB === 'undefined') return createCoalescedStorage<S>(delay)

  let last: StorageValue<S> | null = null
  let pending: { name: string; value: StorageValue<S> } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let chain: Promise<void> = Promise.resolve()
  let warned = false
  let fallback = false

  const warn = (error: unknown) => {
    if (warned) return
    warned = true
    console.warn('[persist] failed to write state', error)
  }

  const writeLocalFallback = (name: string, value: StorageValue<S>) => {
    try {
      localStorage.setItem(name, JSON.stringify(value))
    } catch (error) {
      warn(error)
    }
  }

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (!pending) return
    const { name, value } = pending
    pending = null
    last = value
    if (fallback) {
      writeLocalFallback(name, value)
      return
    }
    chain = chain
      .then(() => writeRecord(name, value))
      .catch((error) => {
        warn(error)
        // IndexedDB can fail (broken profile / private mode): keep the state
        // alive in localStorage instead of dropping it.
        fallback = true
        writeLocalFallback(name, value)
      })
  }

  attachFlushHooks(flush)

  return {
    getItem: async (name) => {
      // Prefer a legacy localStorage copy if present (old installs), and move
      // it into IndexedDB once so the two never diverge.
      try {
        const raw = localStorage.getItem(name)
        if (raw) {
          const value = JSON.parse(raw) as StorageValue<S>
          last = value
          if (!fallback) {
            void writeRecord(name, value)
              .then(() => {
                try {
                  localStorage.removeItem(name)
                } catch {
                  // ignore
                }
              })
              .catch((error) => warn(error))
          }
          return value
        }
      } catch {
        // ignore unreadable localStorage
      }
      if (fallback) return null
      try {
        const stored = await readRecord<StorageValue<S>>(name)
        if (stored) {
          last = stored
          return stored
        }
      } catch (error) {
        warn(error)
      }
      return null
    },
    setItem: (name, value) => {
      if (last && shallowEqualState(last.state, value.state)) {
        // The persisted slice did not change; drop any superseded write.
        pending = null
        return
      }
      pending = { name, value }
      if (timer === null) timer = setTimeout(flush, delay)
    },
    removeItem: (name) => {
      pending = null
      last = null
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      chain = chain.then(() => removeRecord(name)).catch((error) => warn(error))
      try {
        localStorage.removeItem(name)
      } catch {
        // ignore
      }
    },
  }
}
