/**
 * 存储迁移：sheetx → sheetpi（2026-12-03 品牌改名）。
 *
 * 注意：这个文件里的旧名字（sheetx）是故意保留的，批量改名工具不要再动它们——它们就是要被迁移的源。
 *
 * 改名把 localStorage 键前缀（sheetx.*）和 IndexedDB 库名（sheetx-secrets / sheetx-chat / sheetx-pages /
 * sheetx-logs / sheetx）都改了。它们存着用户的 API Key、对话历史、技能、偏好、最近文件、会话快照。
 * 应用启动最早处调用 migrateStorage()：把旧键 / 旧库的内容搬到新的名字下，搬完删旧的。
 *
 * 原则：只在新名字下没有数据时搬（不覆盖已有）；任何一步失败都不影响启动；同源（打包版的 tauri://localhost）
 * 才搬得动——换了 bundle id 之后 WebView 数据目录也会变，那一层由安装脚本把目录拷过去（见 scripts/migrate-app-data.sh）。
 */

const OLD_PREFIX = "sheetx.";
const NEW_PREFIX = "sheetpi.";

/** IndexedDB 旧库名 → 新库名。store 结构由各自的模块在打开时建好，这里只搬记录 */
const DB_MAP: Record<string, string> = {
  "sheetx-secrets": "sheetpi-secrets",
  "sheetx-chat": "sheetpi-chat",
  "sheetx-pages": "sheetpi-pages",
  "sheetx-logs": "sheetpi-logs",
  "sheetx": "sheetpi",
};

const openDb = (name: string): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const req = indexedDB.open(name);
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
  req.onblocked = () => reject(new Error("blocked"));
});

const existsDb = (name: string): Promise<boolean> => new Promise((resolve) => {
  let req: IDBOpenDBRequest;
  try { req = indexedDB.open(name); } catch { resolve(false); return; }
  req.onsuccess = () => { const db = req.result; const has = db.objectStoreNames.length > 0; db.close(); resolve(has); };
  req.onerror = () => resolve(false);
  req.onupgradeneeded = () => { /* 刚被创建出来 = 之前不存在；关掉并由调用方删 */ req.transaction?.abort(); resolve(false); };
});

const countStore = (db: IDBDatabase, store: string): Promise<number> => new Promise((resolve) => {
  try { const rq = db.transaction(store, "readonly").objectStore(store).count(); rq.onsuccess = () => resolve(rq.result); rq.onerror = () => resolve(0); }
  catch { resolve(0); }
});

const deleteDb = (name: string): Promise<void> => new Promise((resolve) => {
  try { const req = indexedDB.deleteDatabase(name); req.onsuccess = () => resolve(); req.onerror = () => resolve(); req.onblocked = () => resolve(); }
  catch { resolve(); }
});

/** 把旧库每个 store 的记录拷进新库（新库对应 store 为空时才拷） */
async function migrateDb(oldName: string, newName: string): Promise<{ copied: number; deletedOld: boolean }> {
  const res = { copied: 0, deletedOld: false };
  let old: IDBDatabase | null = null, neu: IDBDatabase | null = null;
  try {
    old = await openDb(oldName);
    const oldStores = Array.from(old.objectStoreNames);
    if (!oldStores.length) { old.close(); return res; }
    neu = await openDb(newName);
    for (const store of oldStores) {
      if (!neu.objectStoreNames.contains(store)) continue;   // 新库结构由各模块建；这里不建
      if ((await countStore(neu, store)) > 0) continue;       // 新库已有数据：不覆盖
      const rows: any[] = await new Promise<any[]>((resolve) => {
        const out: any[] = [];
        try {
          const cur = old!.transaction(store, "readonly").objectStore(store).openCursor();
          cur.onsuccess = () => { const c = cur.result; if (c) { out.push(c.value); c.continue(); } else resolve(out); };
          cur.onerror = () => resolve(out);
        } catch { resolve(out); }
      });
      if (!rows.length) continue;
      await new Promise<void>((resolve) => {
        try {
          const tx = neu!.transaction(store, "readwrite");
          for (const row of rows) tx.objectStore(store).put(row);
          tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); tx.onabort = () => resolve();
        } catch { resolve(); }
      });
      res.copied += rows.length;
    }
    old.close(); neu.close(); old = null; neu = null;
    await deleteDb(oldName);
    res.deletedOld = true;
  } catch {
    try { old?.close(); } catch { /* ignore */ }
    try { neu?.close(); } catch { /* ignore */ }
  }
  return res;
}

/** localStorage：所有 sheetx.* 键 → sheetpi.*（新键不存在时才写），然后删旧键 */
function migrateLocalStorage(): number {
  let n = 0;
  try {
    const olds: string[] = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(OLD_PREFIX)) olds.push(k); }
    for (const k of olds) {
      const nk = NEW_PREFIX + k.slice(OLD_PREFIX.length);
      if (localStorage.getItem(nk) === null) { const v = localStorage.getItem(k); if (v !== null) { localStorage.setItem(nk, v); n++; } }
      localStorage.removeItem(k);
    }
  } catch { /* ignore */ }
  return n;
}

let started = false;
export const storageMigrated: { ls: number; db: Record<string, number> } = { ls: 0, db: {} };

/** 启动时调用一次。失败不抛，不阻塞启动 */
export async function migrateStorage(): Promise<void> {
  if (started || typeof indexedDB === "undefined") return;
  started = true;
  storageMigrated.ls = migrateLocalStorage();
  for (const [o, n] of Object.entries(DB_MAP)) {
    if (!(await existsDb(o))) continue;
    const r = await migrateDb(o, n);
    storageMigrated.db[o] = r.copied;
  }
}
