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

/** 保存后按文件身份换绑页面索引的注入接口（读写删通过参数注入，Node 可单测——QA 02 加固 P2/P3） */
export interface PageRebindIO {
  loadByIdentity(identity: string): Promise<PageDoc[]>;
  /** identity 传 null/undefined 时只按 key 存（护栏二失败后的退路） */
  save(doc: string, pages: PageDoc[], identity: string | null | undefined): Promise<boolean>;
  deleteIdentity(identity: string): Promise<void>;
  /** 护栏触发回调：宿主在此记 logEvent(pages.guard) */
  onGuard?: (kind: "restore" | "saveFailed", detail: { n?: number; newIdentity?: string | null; prevIdentity?: string | null }) => void;
}

export interface PageRebindResult {
  /** 最终落盘的页面列表；护栏取回旧身份页面时调用方应把它写回内存 */
  pages: PageDoc[];
  /** 护栏一触发：从旧身份把页面取回来了（此时旧索引保留，不删） */
  restored: boolean;
  /** 新身份索引是否写成功 */
  saved: boolean;
}

/**
 * 文件在 SheetPi 里保存后，把页面索引换绑到新文件身份上（QA 02 加固）。
 * 原实现的顺序是「删旧身份索引 → 把内存列表写到新身份」，有两个丢失路径：
 *  - 此时内存列表恰好是空的：旧索引被删 + 新身份写进一个空列表，页面彻底找不回来；
 *  - 新身份写入失败：旧索引已经删了，回不去。
 * 规则（fixplan 2.9）：
 *  1. 删旧索引之前，如果内存列表为空而旧身份下有页面 → 取回内存，且不删旧索引；
 *  2. 新索引写失败 → 不删旧索引，退一步只按 key 存；
 *  3. 护栏触发时由宿主记 pages.guard 事件。
 * 注意：这不是 02 的主体修复（主体挂起等桌面回归），是把「未知原因导致内存列表被清空」
 * 的后果从永久丢失降级为可恢复。
 */
export async function rebindPagesForSavedFile(
  io: PageRebindIO,
  doc: string,
  memoryPages: PageDoc[],
  newIdentity: string | null,
  prevIdentity: string | null,
): Promise<PageRebindResult> {
  if (!newIdentity) return { pages: memoryPages, restored: false, saved: false };
  let pages = memoryPages;
  let restored = false;
  // 护栏一：内存空而旧身份有页面 → 取回内存、不删旧索引
  if (!pages.length && prevIdentity && prevIdentity !== newIdentity) {
    try {
      const old = await io.loadByIdentity(prevIdentity);
      if (old.length) {
        pages = old;
        restored = true;
        io.onGuard?.("restore", { n: old.length, prevIdentity });
      }
    } catch { /* 读不出旧索引按没有处理 */ }
  }
  // 先写新索引（key + 身份同一事务，原子），写成功才清旧索引——顺序换过来护栏二才成立
  let ok = false;
  try {
    ok = await io.save(doc, pages, newIdentity);
  } catch { ok = false; }
  if (!ok) {
    // 护栏二：新索引写失败 → 旧索引不动，退一步只按 key 存
    io.onGuard?.("saveFailed", { newIdentity, prevIdentity });
    try { await io.save(doc, pages, null); } catch { /* ignore */ }
    return { pages, restored, saved: false };
  }
  if (prevIdentity && prevIdentity !== newIdentity && !restored) {
    try { await io.deleteIdentity(prevIdentity); } catch { /* ignore */ }
  }
  return { pages, restored, saved: true };
}
