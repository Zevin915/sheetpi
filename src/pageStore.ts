/** 页面单独持久化（IndexedDB），不依赖工作簿会话缓存，避免大文档/未保存时丢页面。 */
import type { PageDoc } from "./pages";

const DB_NAME = "sheetx-pages";
const STORE = "pages";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "doc" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadPagesForDoc(doc: string): Promise<PageDoc[]> {
  if (!doc) return [];
  try {
    const db = await openDb();
    return await new Promise<PageDoc[]>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(doc);
      req.onsuccess = () => {
        db.close();
        const row = req.result;
        resolve(Array.isArray(row?.pages) ? row.pages : []);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function savePagesForDoc(doc: string, pages: PageDoc[]): Promise<void> {
  if (!doc) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ doc, pages, updatedAt: Date.now() });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}
