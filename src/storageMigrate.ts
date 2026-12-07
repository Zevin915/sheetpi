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
 *
 * 铁律：判断 / 探测库都不要用不带版本的 indexedDB.open()——open 一个不存在的库会把它直接建成 v1 空壳，
 * 之后各模块带相同版本号的 open 不再触发 onupgradeneeded，表永远建不出来（secrets / chat / logs 的空库就是这么来的）。
 * 探测用 existsDb()（indexedDB.databases()）；新库的建表交给各模块带版本的 open（走 src/idbHealth.ts 的自愈逻辑）。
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

/** 用 indexedDB.databases() 判断旧库在不在——不要用 open() 去探测：open 会把不存在的库建成一个空库
 *  （第一版就是这样，每次启动都凭空建出 5 个旧的空库）。老 WebKit 没有 databases() 时退回“当作存在”，
 *  由 migrateDb 打开后发现是空库再删掉。 */
async function existsDb(name: string): Promise<boolean> {
  try {
    if (typeof indexedDB.databases === "function") {
      const list = await indexedDB.databases();
      return (list ?? []).some((d) => d.name === name);
    }
  } catch { /* fall through */ }
  return true;
}

const deleteDb = (name: string): Promise<void> => new Promise((resolve) => {
  try { const req = indexedDB.deleteDatabase(name); req.onsuccess = () => resolve(); req.onerror = () => resolve(); req.onblocked = () => resolve(); }
  catch { resolve(); }
});

/** 把旧库每个 store 的记录拷进新库（新库对应 store 为空时才拷） */
async function migrateDb(oldName: string, newName: string): Promise<{ copied: number; merged: number; keptOld: boolean }> {
  // 2026-12-04 修：第一版是“新库这个 store 非空就整个跳过，但最后无条件删旧库”——被跳过的数据就永久丢了。
  // 现在按 key 合并：旧库里新库没有的 key 才写进去（不覆盖新库已有的值）；
  // 只有所有 store 都处理完、没有出错，才删旧库；任何一步没成，旧库原样保留（下次启动再试）。
  const res = { copied: 0, merged: 0, keptOld: false };
  let old: IDBDatabase | null = null, neu: IDBDatabase | null = null;
  let clean = true;
  try {
    old = await openDb(oldName);
    const oldStores = Array.from(old.objectStoreNames);
    if (!oldStores.length) { old.close(); old = null; await deleteDb(oldName); return res; }
    if (!(await existsDb(newName))) {
      // 新库还不存在：不要用 open() 把它建成空壳（见文件顶部），建表留给各模块自己带版本的 open；旧库保留，下次启动再迁
      res.keptOld = true;
      old.close();
      old = null;
      return res;
    }
    neu = await openDb(newName);
    for (const store of oldStores) {
      if (!neu.objectStoreNames.contains(store)) { clean = false; continue; }   // 新库还没建这个 store：不动，旧库保留
      // 旧库全部记录
      const oldRows: { key: IDBValidKey; value: any }[] = await new Promise<any[]>((resolve) => {
        const out: any[] = [];
        try {
          const cur = old!.transaction(store, "readonly").objectStore(store).openCursor();
          cur.onsuccess = () => { const c = cur.result; if (c) { out.push({ key: c.key, value: c.value }); c.continue(); } else resolve(out); };
          cur.onerror = () => resolve(out);
        } catch { resolve(out); }
      });
      if (!oldRows.length) continue;
      // 新库已有的 key（这些不覆盖）
      const newKeys = new Set<IDBValidKey>(await new Promise<IDBValidKey[]>((resolve) => {
        try {
          const rq = neu!.transaction(store, "readonly").objectStore(store).getAllKeys();
          rq.onsuccess = () => resolve([...(rq.result ?? [])]); rq.onerror = () => resolve([]);
        } catch { resolve([]); }
      }));
      const toWrite = oldRows.filter((r) => !newKeys.has(r.key));
      res.merged += oldRows.length - toWrite.length;
      if (!toWrite.length) continue;
      const wrote = await new Promise<boolean>((resolve) => {
        try {
          const tx = neu!.transaction(store, "readwrite");
          for (const r of toWrite) tx.objectStore(store).put(r.value, r.key);
          tx.oncomplete = () => resolve(true); tx.onerror = () => resolve(false); tx.onabort = () => resolve(false);
        } catch { resolve(false); }
      });
      if (!wrote) { clean = false; continue; }   // 写失败：旧库保留
      res.copied += toWrite.length;
    }
    old.close(); neu.close(); old = null; neu = null;
    if (clean) { await deleteDb(oldName); } else { res.keptOld = true; }
  } catch {
    clean = false; res.keptOld = true;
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
export const storageMigrated: { ls: number; db: Record<string, number>; keptOld?: string[] } = { ls: 0, db: {} };

/** 启动时调用一次。失败不抛，不阻塞启动 */
export async function migrateStorage(): Promise<void> {
  if (started || typeof indexedDB === "undefined") return;
  started = true;
  storageMigrated.ls = migrateLocalStorage();
  for (const [o, n] of Object.entries(DB_MAP)) {
    if (!(await existsDb(o))) continue;
    const r = await migrateDb(o, n);
    storageMigrated.db[o] = r.copied;
    if (r.keptOld) (storageMigrated.keptOld ??= []).push(o);
  }
}
