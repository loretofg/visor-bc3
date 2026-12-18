/**
 * Almacenamiento local en IndexedDB para guardar los archivos .bc3 recientes
 * y poder consultarlos offline en obra sin volver a buscarlos.
 */

const DB_NAME = 'visor_bc3_db';
const DB_VERSION = 1;
const STORE_NAME = 'files';
const MAX_FILES = 8;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveRecentFile(name, arrayBuffer, title = '') {
  try {
    const db = await openDB();
    const id = `${name}::${arrayBuffer.byteLength}`;
    const record = {
      id,
      name,
      title: title || name,
      size: arrayBuffer.byteLength,
      updatedAt: Date.now(),
      buffer: arrayBuffer
    };

    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.put(record);

    await new Promise((res, rej) => {
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });

    // Limpiar antiguos si hay más de MAX_FILES
    const all = await listRecentFiles();
    if (all.length > MAX_FILES) {
      const txDel = db.transaction(STORE_NAME, 'readwrite');
      const storeDel = txDel.objectStore(STORE_NAME);
      for (let i = MAX_FILES; i < all.length; i++) {
        storeDel.delete(all[i].id);
      }
    }
    return id;
  } catch (err) {
    console.warn('No se pudo guardar en IndexedDB:', err);
    return null;
  }
}

export async function listRecentFiles() {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    const items = await new Promise((res, rej) => {
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (err) {
    console.warn('No se pudo leer IndexedDB:', err);
    return [];
  }
}

export async function getRecentFile(id) {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    return await new Promise((res, rej) => {
      req.onsuccess = () => res(req.result || null);
      req.onerror = () => rej(req.error);
    });
  } catch (err) {
    return null;
  }
}

export async function deleteRecentFile(id) {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
  } catch (_) {}
}
