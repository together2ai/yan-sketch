/**
 * The picture spool in the webview's IndexedDB: where a picture is kept
 * ahead of any journal that only names it (see pictures.ts).
 *
 * Neither node nor happy-dom has an IndexedDB: the unit tests run `put`
 * and `get` over a small stand-in for one, and no test runs `sweep`. So it
 * is kept to what the three methods need.
 */

import type { PictureSpool } from './pictures';
import type { SceneFileRecord } from './types';

const DATABASE = 'inkboard-pictures';
/** key -> `{ mimeType, dataURL }`. */
const PICTURES = 'pictures';
/** key -> when it was last put, in ms: what a sweep goes by. */
const SEEN = 'seen';

/** The spool in the webview's IndexedDB, or `null` when there is none or it cannot be opened. Never rejects. */
export function openPictureSpool(factory?: IDBFactory): Promise<PictureSpool | null> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      // Inside the `try`: where storage is refused altogether, reading the global is what throws.
      const idb = factory ?? globalThis.indexedDB;
      if (!idb) return resolve(null);
      request = idb.open(DATABASE, 1);
    } catch {
      return resolve(null);
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(PICTURES);
      db.createObjectStore(SEEN);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
    request.onsuccess = () => {
      const db = request.result;
      // A later build asking for other stores is not kept waiting by this window.
      db.onversionchange = () => db.close();
      resolve(spoolIn(db));
    };
  });
}

function spoolIn(db: IDBDatabase): PictureSpool {
  return {
    put(key, record) {
      return new Promise<void>((resolve, reject) => {
        try {
          const tx = db.transaction([PICTURES, SEEN], 'readwrite');
          tx.oncomplete = () => resolve();
          // A request that fails says why itself, before the transaction does; one that cannot be kept (no room) says so only there.
          tx.onabort = tx.onerror = (event) => reject(tx.error ?? (event.target as IDBRequest | null)?.error ?? new Error('写入失败'));
          tx.objectStore(SEEN).put(Date.now(), key);
          const pictures = tx.objectStore(PICTURES);
          const counted = pictures.count(key);
          counted.onsuccess = () => {
            // A picture already there is not written again: only when it was last put is.
            if (counted.result === 0) pictures.put({ mimeType: record.mimeType, dataURL: record.dataURL }, key);
          };
        } catch (error) {
          reject(error);
        }
      });
    },

    get(keys) {
      return new Promise((resolve, reject) => {
        const found = new Map<string, SceneFileRecord>();
        if (keys.length === 0) return resolve(found);
        try {
          const tx = db.transaction(PICTURES, 'readonly');
          tx.oncomplete = () => resolve(found);
          // Not with what was read so far: a key left out says "not there", and only a read that went through can say that.
          tx.onabort = tx.onerror = (event) => reject(tx.error ?? (event.target as IDBRequest | null)?.error ?? new Error('读取失败'));
          const pictures = tx.objectStore(PICTURES);
          for (const key of keys) {
            const request = pictures.get(key);
            request.onsuccess = () => {
              const value: unknown = request.result;
              if (typeof value !== 'object' || value === null) return;
              const { mimeType, dataURL } = value as Record<string, unknown>;
              if (typeof mimeType === 'string' && typeof dataURL === 'string') found.set(key, { mimeType, dataURL });
            };
          }
        } catch (error) {
          // The connection is closed, or the store is gone: nothing was read.
          reject(error);
        }
      });
    },

    sweep(keep, maxAgeMs) {
      return new Promise<void>((resolve) => {
        const done = () => resolve();
        try {
          const oldest = Date.now() - maxAgeMs;
          const tx = db.transaction([PICTURES, SEEN], 'readwrite');
          tx.oncomplete = tx.onabort = tx.onerror = done;
          const pictures = tx.objectStore(PICTURES);
          const walk = tx.objectStore(SEEN).openCursor();
          walk.onsuccess = () => {
            const cursor = walk.result;
            if (!cursor) return;
            const at: unknown = cursor.value;
            // What was put not long ago may be another window's, about to be named by its journal.
            if (!keep.has(String(cursor.key)) && !(typeof at === 'number' && at >= oldest)) {
              cursor.delete();
              pictures.delete(cursor.key);
            }
            cursor.continue();
          };
        } catch {
          done();
        }
      });
    },
  };
}
