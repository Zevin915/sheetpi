/** 页面单独持久化（IndexedDB），不依赖工作簿会话缓存，避免大文档/未保存时丢页面。
 *  页面同时按“标签 key”和“文件身份”存：
 *  - key：同一次会话/稳定路径（桌面端 path）重开时直接找回；
 *  - 身份：浏览器文件句柄 / 拖入 / input 打开的文件 key 每次都会变，用文件名+大小+内容指纹认领。
 *  内存文档（没有 ref / 身份）只按 key 存，不会按身份认领，因此同名的新文档不会串页面。 */
import { closeQuietly, openDbChecked } from "./idbHealth";
import type { PageDoc } from "./pages";

const DB_NAME = "sheetpi-pages";
const STORE = "pages";
const IDENTITY_STORE = "pagesByIdentity";

function openDb(): Promise<IDBDatabase> {
  return openDbChecked(DB_NAME, 2, [STORE, IDENTITY_STORE], (db) => {
    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "doc" });
    if (!db.objectStoreNames.contains(IDENTITY_STORE)) db.createObjectStore(IDENTITY_STORE, { keyPath: "identity" });
  });
}

export async function loadPagesForDoc(doc: string): Promise<PageDoc[]> {
  if (!doc) return [];
  try {
    const db = await openDb();
    try {
      return await new Promise<PageDoc[]>((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(doc);
        req.onsuccess = () => {
          const row = req.result;
          resolve(Array.isArray(row?.pages) ? row.pages : []);
        };
        req.onerror = () => reject(req.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    return [];
  }
}

/** 保存后返回是否真的写成功（关闭标签时据此决定能不能跳过“未保存”确认） */
export async function savePagesForDoc(doc: string, pages: PageDoc[], identity?: string | null): Promise<boolean> {
  if (!doc) return false;
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE, IDENTITY_STORE], "readwrite");
        tx.objectStore(STORE).put({ doc, pages, updatedAt: Date.now() });
        if (identity) tx.objectStore(IDENTITY_STORE).put({ identity, pages, updatedAt: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      closeQuietly(db);
    }
    return true;
  } catch {
    return false;
  }
}

/** 按文件身份找页面（句柄/拖入打开的文件，标签 key 每次打开都会变） */
export async function loadPagesForIdentity(identity: string): Promise<PageDoc[]> {
  if (!identity) return [];
  try {
    const db = await openDb();
    try {
      return await new Promise<PageDoc[]>((resolve, reject) => {
        const tx = db.transaction(IDENTITY_STORE, "readonly");
        const req = tx.objectStore(IDENTITY_STORE).get(identity);
        req.onsuccess = () => {
          const row = req.result;
          resolve(Array.isArray(row?.pages) ? row.pages : []);
        };
        req.onerror = () => reject(req.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    return [];
  }
}

/** 文件在 SheetPi 里保存后内容/大小变了：旧身份索引要清掉，避免留下过期页面 */
export async function deletePagesByIdentity(identity: string): Promise<void> {
  if (!identity) return;
  try {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDENTITY_STORE, "readwrite");
        tx.objectStore(IDENTITY_STORE).delete(identity);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      closeQuietly(db);
    }
  } catch {
    /* ignore */
  }
}
