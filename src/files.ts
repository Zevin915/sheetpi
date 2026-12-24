// 文件打开/保存：双后端 —— 桌面(Tauri 原生对话框+fs) / 浏览器(File System Access + 下载兜底)
// 最近打开与崩溃备份：IndexedDB
import { snapshotToXlsx, xlsxToSnapshot } from "./convert";
import { LIMITS } from "./limits";
import { t, tf } from "./i18n";
import { appConfirm } from "./appConfirm";
import { closeQuietly, openDbChecked } from "./idbHealth";

/** 文件身份戳：修改时间（毫秒）+ 字节数，用来发现"打开之后文件被别的程序改过" */
export interface FileStamp { mtime: number; size: number }

/** 文件引用：桌面存路径，浏览器存句柄 */
export interface FileRef {
  name: string;
  path?: string;                    // Tauri 后端
  handle?: FileSystemFileHandle;    // FSA 后端
  /** 打开/上次保存时记录的身份戳；写回前用它判断文件是否被别的程序改过 */
  stamp?: FileStamp;
}

export interface LargeFileInfo { cells: number; rows: number; cols: number; sheets: { name: string; rows: number; cols: number }[]; }

export interface OpenedFile {
  name: string;
  ref: FileRef;
  snapshot: any;
  large?: LargeFileInfo;
  /** 打开失败的原因（一次拖入多个文件时，坏文件跳过，其余照常打开） */
  error?: string;
}

/** 该引用是否指向 CSV（写回时必须走 CSV 序列化，绝不能写 xlsx 二进制） */
export function isCsvRef(ref: FileRef | null | undefined): boolean {
  return !!ref && /\.csv$/i.test(ref.name || ref.path || "");
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const fsaSupported = typeof window !== "undefined" && typeof (window as any).showOpenFilePicker === "function";
/** 是否具备"写回原文件"能力（Tauri 路径 / FSA 句柄）。false 时自动保存必须静默化，否则每 15s 触发一次下载 */
export const canWriteBack = isTauri || fsaSupported;

const XLSX_EXT = ["xlsx"];

const TAURI_MODULES = {
  "plugin-fs": () => import("@tauri-apps/plugin-fs"),
  "plugin-dialog": () => import("@tauri-apps/plugin-dialog"),
} as const;

async function tauriMod<T = any>(name: keyof typeof TAURI_MODULES): Promise<T> {
  const loader = TAURI_MODULES[name];
  if (!loader) throw new Error(tf("files.unknownTauriModule", { name }));
  return (await loader()) as T;
}

function extFilter() {
  return [{ name: t("files.spreadsheetFilter"), extensions: XLSX_EXT }];
}

/* ---------- IndexedDB：最近打开 + 备份 ---------- */

function idb(): Promise<IDBDatabase> {
  return openDbChecked("sheetpi", 4, ["recents", "backups", "session", "snapshots"], (db) => {
    if (!db.objectStoreNames.contains("recents")) db.createObjectStore("recents", { keyPath: "name" });
    if (!db.objectStoreNames.contains("backups")) db.createObjectStore("backups");
    if (!db.objectStoreNames.contains("session")) db.createObjectStore("session");
    if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots");
  });
}

export interface RecentEntry { name: string; ref: FileRef; ts: number; }

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error ?? new Error(t("files.idbAborted")));
  });
}

export async function listRecents(): Promise<RecentEntry[]> {
  const db = await idb();
  return new Promise((res, rej) => {
    const req = db.transaction("recents").objectStore("recents").getAll();
    req.onsuccess = () => {
      db.close();
      res(((req.result ?? []) as RecentEntry[]).sort((a, b) => b.ts - a.ts).slice(0, 10));
    };
    req.onerror = () => { db.close(); rej(req.error); };
  });
}

export async function addRecent(name: string, ref: FileRef) {
  const db = await idb();
  try {
    const tx = db.transaction("recents", "readwrite");
    tx.objectStore("recents").put({ name, ref, ts: Date.now() });
    await txDone(tx);
  } finally { closeQuietly(db); }
}

export async function removeRecent(name: string) {
  const db = await idb();
  try {
    const tx = db.transaction("recents", "readwrite");
    tx.objectStore("recents").delete(name);
    await txDone(tx);
  } finally { closeQuietly(db); }
}

/* ---------- 非活动标签快照缓存（LRU 释放内存，切换时恢复） ---------- */

export async function cacheSnapshot(key: string, snapshot: any): Promise<void> {
  const db = await idb();
  try {
    const tx = db.transaction("snapshots", "readwrite");
    tx.objectStore("snapshots").put(snapshot, key);
    await txDone(tx);
  } finally { closeQuietly(db); }
}

export async function loadCachedSnapshot(key: string): Promise<any | null> {
  const db = await idb();
  return new Promise((res) => {
    const req = db.transaction("snapshots").objectStore("snapshots").get(key);
    req.onsuccess = () => { db.close(); res(req.result ?? null); };
    req.onerror = () => { db.close(); res(null); };
  });
}

export async function dropCachedSnapshot(key: string): Promise<void> {
  const db = await idb();
  try {
    const tx = db.transaction("snapshots", "readwrite");
    tx.objectStore("snapshots").delete(key);
    await txDone(tx);
  } catch { /* ignore */ } finally { closeQuietly(db); }
}

/* ---------- 会话恢复（刷新后自动恢复打开的标签） ---------- */

export interface SessionDoc {
  name: string; ref: FileRef | null; snapshot: any; dirty?: boolean; key?: string;
  /** 带脏只是因为改了页面（页面已单独落盘）：刷新恢复后关闭这个标签不必弹“未保存”确认 */
  pagesOnly?: boolean;
  /** 快照太大、但文件在磁盘上且没有未保存修改：不存快照，恢复时按路径重新打开 */
  reopen?: "path";
}

/** 会话恢复最多保留的标签数（够覆盖日常使用；不设成无限是为了 IndexedDB 写入可控） */
export const SESSION_MAX_DOCS = 50;

export interface SessionPlan<T> {
  /** 要写进会话恢复点的标签（保持原有标签顺序） */
  kept: T[];
  /** 因为快照太大、放不进预算而没保存的文档 key（数量上限导致的跳过不算） */
  skippedKeys: string[];
  /** 连当前标签自己都放不进预算（上层据此提示“快照过大”） */
  skippedActive: boolean;
}

/** 规划会话恢复点：永不为个别大标签整批放弃。
 *  加入顺序：当前标签 → 有未保存修改的标签（recentKeys 给出时按最近使用顺序，否则按标签顺序）→ 其余按标签顺序。
 *  任何一步放不下（超过 maxCells 预算或超过 max 个）就只跳过那一个，继续处理下一个，
 *  所以一个 55 万格的大文档不会连累其它小标签（报告 2.25 的“其它小标签一起不受保护”）。 */
export function planSessionDocs<T extends { name: string; key?: string; dirty?: boolean }>(
  docs: T[],
  activeName?: string,
  opts: { max?: number; maxCells?: number; cells?: (doc: T) => number; recentKeys?: string[] } = {},
): SessionPlan<T> {
  const max = opts.max ?? SESSION_MAX_DOCS;
  const maxCells = opts.maxCells ?? Infinity;
  const cells = opts.cells ?? (() => 0);
  const keep = new Set<number>();
  let total = 0;

  const activeIdx = activeName === undefined ? -1 : docs.findIndex((d) => d.name === activeName);
  const order: number[] = [];
  const seen = new Set<number>();
  const push = (i: number) => { if (i >= 0 && !seen.has(i)) { seen.add(i); order.push(i); } };
  push(activeIdx); // 当前标签先放：它自己放不下也只跳过它，其余照常
  const rank = new Map<string, number>();
  (opts.recentKeys ?? []).forEach((k, i) => { if (!rank.has(k)) rank.set(k, i); });
  const dirtyIdx = docs.map((_, i) => i).filter((i) => docs[i].dirty && i !== activeIdx);
  dirtyIdx.sort((a, b) => (rank.get(docs[a].key ?? "") ?? Infinity) - (rank.get(docs[b].key ?? "") ?? Infinity) || a - b);
  for (const i of dirtyIdx) push(i);
  for (let i = 0; i < docs.length; i++) push(i);

  const skippedIdx: number[] = [];
  for (const i of order) {
    if (keep.size >= max) break; // 数量到上限：后面的不再放（与“太大”区分，不进 skippedKeys）
    const n = cells(docs[i]);
    if (total + n > maxCells) { skippedIdx.push(i); continue; }
    keep.add(i);
    total += n;
  }
  return {
    kept: docs.filter((_, i) => keep.has(i)),
    skippedKeys: skippedIdx.map((i) => docs[i].key).filter((k): k is string => !!k),
    skippedActive: activeIdx >= 0 && !keep.has(activeIdx),
  };
}

/** 只关心“保留哪些标签”时的简便包装 */
export function pickSessionDocs<T extends { name: string; key?: string; dirty?: boolean }>(
  docs: T[],
  activeName?: string,
  opts: { max?: number; maxCells?: number; cells?: (doc: T) => number; recentKeys?: string[] } = {},
): T[] {
  return planSessionDocs(docs, activeName, opts).kept;
}

function snapshotCellCount(snap: any): number {
  // 只认转换层写的 __stats.cells（行数 × 列数）；没有统计时才数实际有值的单元格。
  // 不能按行列面积累加：空白网格会让小文件被误判成大文件。
  const stats = snap?.__stats;
  if (stats && Number.isFinite(Number(stats.cells))) return Number(stats.cells);
  const sheets = Array.isArray(snap?.sheets) ? snap.sheets : Object.values(snap?.sheets ?? {});
  let n = 0;
  for (const sd of sheets as any[]) {
    const cd = sd?.cellData ?? {};
    for (const rk of Object.keys(cd)) {
      n += Object.keys(cd[rk] ?? {}).length;
      // 活跃快照可能没有 __stats；超过阈值就提前返回，避免百万行全扫
      if (n > LIMITS.sessionSkipCells) return n;
    }
  }
  return n;
}

/** 这份快照是否放不进会话恢复点的单元格预算 */
export function sessionSnapshotTooLarge(snapshot: any): boolean {
  return snapshotCellCount(snapshot) > LIMITS.sessionSkipCells;
}

/** 保存会话恢复点。预算内尽量多写：个别大标签只跳过它自己，不再整批放弃。
 *  skipped 只在“连当前标签都放不下”时为 true（保持旧字段语义）；skippedKeys 列出因太大没保存的 key。 */
export async function saveSession(docs: SessionDoc[], activeName?: string): Promise<{ saved: number; total: number; skipped?: boolean; skippedKeys?: string[] }> {
  const db = await idb();
  const count = (d: SessionDoc) => snapshotCellCount(d?.snapshot);
  const plan = planSessionDocs(docs, activeName, { max: SESSION_MAX_DOCS, maxCells: LIMITS.sessionSkipCells, cells: count });
  try {
    // 一个都放不下（当前标签自己就超预算）：保留上一次的恢复点，由上层提示
    if (!plan.kept.length) {
      return { saved: 0, total: docs.length, skipped: plan.skippedActive || undefined, skippedKeys: plan.skippedKeys.length ? plan.skippedKeys : undefined };
    }
    const tx = db.transaction("session", "readwrite");
    tx.objectStore("session").put({ docs: plan.kept, activeName, ts: Date.now() }, "open");
    await txDone(tx);
    return {
      saved: plan.kept.length,
      total: docs.length,
      skipped: plan.skippedActive || undefined,
      skippedKeys: plan.skippedKeys.length ? plan.skippedKeys : undefined,
    };
  } finally { closeQuietly(db); }
}

export async function loadSession(): Promise<{ docs: SessionDoc[]; activeName?: string } | null> {
  const db = await idb();
  return new Promise((res, rej) => {
    const req = db.transaction("session").objectStore("session").get("open");
    req.onsuccess = () => { db.close(); res((req.result as any) ?? null); };
    req.onerror = () => { db.close(); rej(req.error); };
  });
}

export async function clearSession(): Promise<void> {
  const db = await idb();
  try {
    const tx = db.transaction("session", "readwrite");
    tx.objectStore("session").delete("open");
    await txDone(tx);
  } finally { closeQuietly(db); }
}

/* ---------- 崩溃恢复备份 ---------- */

export interface BackupEntry { snapshot: any; name: string; ts: number; }

export async function saveBackup(snapshot: any, name: string): Promise<void> {
  const db = await idb();
  try {
    const tx = db.transaction("backups", "readwrite");
    tx.objectStore("backups").put({ snapshot, name, ts: Date.now() }, "unsaved");
    await txDone(tx);
  } finally { closeQuietly(db); }
}

export async function getBackup(): Promise<BackupEntry | null> {
  const db = await idb();
  return new Promise((res, rej) => {
    const req = db.transaction("backups").objectStore("backups").get("unsaved");
    req.onsuccess = () => { db.close(); res((req.result as BackupEntry) ?? null); };
    req.onerror = () => { db.close(); rej(req.error); };
  });
}

export async function clearBackup(): Promise<void> {
  const db = await idb();
  try {
    const tx = db.transaction("backups", "readwrite");
    tx.objectStore("backups").delete("unsaved");
    await txDone(tx);
  } finally { closeQuietly(db); }
}

/* ---------- 解析 ---------- */

async function warnWebLarge(file: File): Promise<boolean> {
  if (file.size <= LIMITS.webWarnBytes) return true;
  return appConfirm(tf("files.webLargeConfirm", { mb: (file.size / 1024 / 1024).toFixed(1) }));
}

/** OLE 复合文档的文件头：加密的 xlsx（以及旧版 .xls/.doc）都是这个容器 */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function isOleCompound(buf: ArrayBuffer | Uint8Array | null | undefined): boolean {
  if (!buf) return false;
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < OLE_MAGIC.length) return false;
  return OLE_MAGIC.every((x, i) => b[i] === x);
}

/** 加密文件的提示。常量在模块加载时按当时语言算一次（供外部按值比对）；抛错处用 t() 取当前语言 */
/** 加密文件的提示。**按当前语言取**（不是模块加载时算死的常量）：
 *  实测没有任何调用方按值比对这段文字，所以做成函数不会有副作用，且切语言后立即正确。 */
export const encryptedFileMessage = () => t("files.encrypted");

/** 打开前的检查：把 OLE 容器直接交给 xlsx 解析只会得到 “Can't find end of central directory” 这类英文报错。
 *  OLE 头有两种常见来源：.xls 旧格式（Excel 97-2003）和加密的 xlsx——按扩展名区分提示（Windows 测试 G6）。 */
export function assertReadableWorkbook(buf: ArrayBuffer | Uint8Array, name?: string): void {
  if (!isOleCompound(buf)) return;
  if (name && /\.xls$/i.test(name) && !/\.xlsx$/i.test(name)) throw new Error(t("files.legacyXls"));
  throw new Error(t("files.encrypted"));
}

async function parseBuffer(name: string, buf: ArrayBuffer) {
  if (/\.csv$/i.test(name)) return csvToSnapshot(name, buf);
  assertReadableWorkbook(buf, name);
  try {
    return await xlsxToSnapshot(buf);
  } catch (e: any) {
    // 解析失败的原始异常（如 “Cannot set properties of undefined (setting 'sheetNo')”）对用户没意义：
    // 给一句可行动的中文提示，原始错误进 console 便于排查（Windows 测试 G6）
    console.warn("[open] 解析失败", name, e);
    throw new Error(t("files.parseFailed"));
  }
}

function readFileRef(ref: FileRef): Promise<OpenedFile> {
  if (ref.handle) return readFsaHandle(ref.handle);
  if (ref.path) return readTauriPath(ref.path);
  return Promise.reject(new Error(t("files.invalidFileRef")));
}

/** Tauri fs 插件的作用域（capabilities/default.json 的 fs:scope）只放行 *.xlsx / *.csv /
 *  *.sheetpi.tmp。CLI 参数、最近列表这类不经文件对话框的路径，选错文件时会撞上插件的
 *  英文报错「forbidden path: …」（Windows 测试 ⑦）。在读文件之前先按扩展名拦下，给中文提示：
 *  .xls 给与对话框路径同一句「暂不支持旧格式」（G6），其余不在作用域内的给可行动的说明。 */
function assertPathInFsScope(name: string): void {
  if (/\.(xlsx|csv|sheetpi\.tmp)$/i.test(name)) return;
  if (/\.xls$/i.test(name)) throw new Error(t("files.legacyXls"));
  throw new Error(tf("files.pathOutsideScope", { name }));
}

async function readTauriPath(path: string): Promise<OpenedFile> {
  // Windows 路径分隔符是 \，macOS/Linux 是 /，两种都要切（同 NativeDataModal）
  const name = path.split(/[\\/]/).pop() || path;
  assertPathInFsScope(name);
  const fs = await tauriMod("plugin-fs");
  const ref: FileRef = { name, path };
  // 先 stat 再读内容：读的过程中文件被改，下次保存会按“被改过”提示，方向是保守的
  const stamp = await readFileStamp(ref);
  if (stamp) ref.stamp = stamp;
  const data: Uint8Array = await fs.readFile(path);
  const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  // 大文件先做原生尺寸预检：避免 ExcelJS/Univer 把整本 8M 格灌进内存后再卡死
  // 复现用：VITE_FORCE_FULL=1 时绕过大文件预检，强制全量加载。
  const forceFull = import.meta.env.DEV && import.meta.env.VITE_FORCE_FULL === "1";
  if (/\.xlsx$/i.test(name) && isTauri && !forceFull) {
    try {
      const { nativeXlsxInfo } = await import("./native");
      const info = await nativeXlsxInfo(path);
      const cells = info.sheets.reduce((n, s) => n + s.rows * s.cols, 0);
      if (cells >= LIMITS.tauriNormalMaxCells) {
        return {
          name, ref, snapshot: null,
          large: { cells, rows: Math.max(...info.sheets.map((s) => s.rows), 0), cols: Math.max(...info.sheets.map((s) => s.cols), 0), sheets: info.sheets },
        };
      }
    } catch { /* 预检失败则走普通加载 */ }
  }
  return { name, ref, snapshot: await parseBuffer(name, buf) };
}

async function readFsaHandle(handle: FileSystemFileHandle): Promise<OpenedFile> {
  const file = await handle.getFile();
  if (!(await warnWebLarge(file))) throw new DOMException(t("files.openCancelled"), "AbortError");
  const buf = await file.arrayBuffer();
  // getFile() 的 size/lastModified 与读到内容出自同一时刻，直接拿来做身份戳
  const ref: FileRef = { name: file.name, handle, stamp: { mtime: file.lastModified, size: file.size } };
  return { name: file.name, ref, snapshot: await parseBuffer(file.name, buf) };
}

/* ---------- 打开 ---------- */

export async function openFile(): Promise<OpenedFile | null> {
  if (isTauri) {
    const dialog = await tauriMod("plugin-dialog");
    const path: string | null = await dialog.open({
      multiple: false,
      // .xls 也放行：选进来才能给出「暂不支持 .xls 旧格式」的明确提示，而不是灰着选不了（G6）
      filters: [{ name: t("files.spreadsheetFilter"), extensions: ["xlsx", "csv", "xls"] }],
    });
    if (!path) return null;
    return readTauriPath(path);
  }
  if (fsaSupported) {
    try {
      const [handle] = await (window as any).showOpenFilePicker({
        types: [{ description: t("files.spreadsheetFilter"), accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"], "text/csv": [".csv"] } }],
        multiple: false,
        // 默认只给读权限，之后 createWritable() 会直接 NotAllowedError：按“要编辑”来选，选中的文件才能写回
        mode: "readwrite",
      });
      return readFsaHandle(handle);
    } catch (e: any) {
      if (e?.name === "AbortError") return null;
      console.warn(t("files.openPickerFallback"), e);
    }
  }
  // 兜底：<input type=file>
  const file = await pickInputFile();
  if (!file) return null;
  if (!(await warnWebLarge(file))) return null;
  const buf = await file.arrayBuffer();
  return { name: file.name, ref: { name: file.name }, snapshot: await parseBuffer(file.name, buf) };
}

/** 桌面版：打开一个已知路径的文件（系统通过「打开方式」/ 双击关联文件 / 拖到应用图标上交来的），和对话框选中的走同一套读取 */
export function openTauriPath(path: string): Promise<OpenedFile> {
  return readTauriPath(path);
}

export async function openRecent(entry: RecentEntry): Promise<OpenedFile | null> {
  try {
    if (entry.ref.handle) {
      const p = await (entry.ref.handle as any).queryPermission?.({ mode: "readwrite" });
      if (p && p !== "granted") {
        const r = await (entry.ref.handle as any).requestPermission?.({ mode: "readwrite" });
        if (r !== "granted") return null;
      }
    }
    return await readFileRef(entry.ref);
  } catch (e: any) {
    // 只有“文件不存在/句柄失效”才移除记录；临时权限错误不应删最近
    if (e?.name === "NotFoundError" || e?.name === "NotAllowedError" || e?.name === "SecurityError") {
      await removeRecent(entry.name);
    }
    return null;
  }
}

/* ---------- 拖拽打开 ---------- */

/** 处理拖拽进窗口的文件（xlsx/csv/xls），返回可加载的快照结构。
 *  .xls 也要接住：进来才能给出「暂不支持旧格式」提示，而不是被扩展名过滤静默丢掉（G6）。 */
export async function openDroppedFiles(files: FileList | File[]): Promise<OpenedFile | null> {
  const file = Array.from(files).find((f) => /\.(xlsx|csv|xls)$/i.test(f.name));
  if (!file) return null;
  if (!(await warnWebLarge(file))) return null;
  const buf = await file.arrayBuffer();
  return { name: file.name, ref: { name: file.name }, snapshot: await parseBuffer(file.name, buf) };
}

/** 一次拖入多个文件时用这个：逐个打开，坏文件不拖累其余文件（失败的带 error 字段返回，snapshot 为 null）。
 *  openDroppedFiles 的行为保持不变（只开第一个），老调用方不受影响。 */
export async function openDroppedFilesAll(files: FileList | File[]): Promise<OpenedFile[]> {
  const picked = Array.from(files ?? []).filter((f) => /\.(xlsx|csv|xls)$/i.test(f.name));
  const out: OpenedFile[] = [];
  for (const file of picked) {
    if (!(await warnWebLarge(file))) continue;
    const ref: FileRef = { name: file.name };
    try {
      const buf = await file.arrayBuffer();
      out.push({ name: file.name, ref, snapshot: await parseBuffer(file.name, buf) });
    } catch (e: any) {
      out.push({ name: file.name, ref, snapshot: null, error: String(e?.message ?? e) });
    }
  }
  return out;
}

function pickInputFile(): Promise<File | null> {
  return new Promise((res) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xlsx,.csv,.xls";
    input.onchange = () => res(input.files?.[0] ?? null);
    // 现代浏览器：用户取消文件选择也要 resolve，否则打开流程会永久挂起
    input.addEventListener("cancel", () => res(null));
    input.click();
  });
}

/* ---------- 保存 ---------- */

/** 写回前发现文件被别的程序改过时的提示（App 会把它显示在「保存失败：…」后面）。
 *  常量在模块加载时按当时语言算一次（供外部按值比对）；抛错处用 t() 取当前语言 */
/** 文件被外部修改时的提示。同上：按当前语言取。 */
export const fileChangedMessage = () => t("files.changedExternally");
/** 冲突错误的 code：上层可以用 e?.code === FILE_CHANGED_CODE 区分，决定是否询问「覆盖」 */
export const FILE_CHANGED_CODE = "FILE_CHANGED";

/** 两枚身份戳是否不同。任一侧为空（记录不到）时返回 false：无法判断就不阻止保存。 */
export function stampChanged(prev: FileStamp | null | undefined, next: FileStamp | null | undefined): boolean {
  if (!prev || !next) return false;
  return prev.size !== next.size || prev.mtime !== next.mtime;
}

/** 文件当前的身份戳；句柄失效 / 文件不存在 / 没有路径时返回 null */
export async function readFileStamp(ref: FileRef): Promise<FileStamp | null> {
  try {
    if (ref.handle) {
      const file = await ref.handle.getFile();
      return { mtime: file.lastModified, size: file.size };
    }
    if (ref.path) {
      const fs = await tauriMod("plugin-fs");
      const st = await fs.stat(ref.path);
      return { mtime: Number(st?.mtime) || 0, size: Number(st?.size) || 0 };
    }
  } catch { /* 记录不到就跳过冲突检测 */ }
  return null;
}

/** 写回已关联的文件；没有 ref（input/拖拽兜底打开的）返回 false 让上层走另存为。
 *  CSV 必须写回真正的 CSV 文本；写 xlsx 二进制到 .csv 会直接毁掉原文件。
 *  写入前比对身份戳：文件在打开/上次保存之后被别的程序改过时不覆盖，抛 FILE_CHANGED_MESSAGE；
 *  options.force 用于用户确认覆盖后重试。 */
export async function writeFileRef(ref: FileRef, snapshot: any, options: { force?: boolean } = {}): Promise<boolean> {
  if (!ref.path && !ref.handle) return false;
  if (!options.force) {
    const current = await readFileStamp(ref);
    if (stampChanged(ref.stamp, current)) {
      const err: any = new Error(t("files.changedExternally"));
      err.code = FILE_CHANGED_CODE;
      throw err;
    }
  }
  const csv = isCsvRef(ref);
  const bytes = csv
    ? new TextEncoder().encode(snapshotToCsv(snapshot, { protectFormulaText: false }))
    : new Uint8Array(await snapshotToXlsx(snapshot));
  if (ref.path) {
    const fs = await tauriMod("plugin-fs");
    // 非原子覆盖：先写同目录临时文件，再 rename，写坏时保留原文件
    const tmp = `${ref.path}.sheetpi.tmp`;
    try {
      await fs.writeFile(tmp, bytes);
      await fs.rename(tmp, ref.path);
    } catch (e) {
      try { await fs.remove?.(tmp); } catch { /* ignore */ }
      throw e;
    }
  } else if (ref.handle) {
    let writable: FileSystemWritableFileStream;
    try {
      writable = await ref.handle.createWritable();
    } catch (e: any) {
      // 句柄只有读权限（旧版本打开的、或从会话恢复的）：借“保存”这次点击补要写权限，用户拒绝就按保存失败处理
      const granted = await (ref.handle as any).requestPermission?.({ mode: "readwrite" }).catch(() => null);
      if (granted !== "granted") throw e;
      writable = await ref.handle.createWritable();
    }
    await writable.write(bytes);
    await writable.close();
  }
  // 记下这次写出的文件状态，下一次保存以它为基准
  const after = await readFileStamp(ref);
  if (after) ref.stamp = after;
  return true;
}

export type SaveAsResult =
  | { kind: "saved"; name: string; ref: FileRef }   // 已写回文件（路径/句柄）
  | { kind: "downloaded"; name: string }            // 已触发浏览器下载（移动端/不安全上下文）
  | null;                                          // 用户取消

export async function saveAsNew(snapshot: any, suggestedName = t("files.defaultWorkbookName")): Promise<SaveAsResult> {
  // 另存为永远写 xlsx；CSV 来源的 `.csv` 建议名必须改成 `.xlsx`，否则会出现 xlsx 内容 + .csv 扩展名
  const xlsxName = suggestedName.replace(/\.(csv|xlsx)$/i, "") + ".xlsx";
  if (isTauri) {
    const dialog = await tauriMod("plugin-dialog");
    const path: string | null = await dialog.save({
      defaultPath: xlsxName,
      filters: extFilter(),
    });
    if (!path) return null;
    const name = path.split(/[\\/]/).pop() || t("files.defaultWorkbookName");
    const ref: FileRef = { name, path };
    const ok = await writeFileRef(ref, snapshot);
    return ok ? { kind: "saved", name, ref } : null;
  }
  if (typeof (window as any).showSaveFilePicker === "function") {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: xlsxName,
        types: [{ description: t("files.spreadsheetFilter"), accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"] } }],
      });
      const bytes = new Uint8Array(await snapshotToXlsx(snapshot));
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      const ref: FileRef = { name: handle.name, handle };
      const stamp = await readFileStamp(ref);
      if (stamp) ref.stamp = stamp;
      return { kind: "saved", name: handle.name, ref };
    } catch (e: any) {
      if (e?.name === "AbortError") return null; // 用户取消，不算失败
      console.warn(t("files.savePickerFallback"), e);
    }
  }
  // 无 FSA（http 非安全上下文 / 手机浏览器）：明确询问再下载，绝不静默下载
  const dlName = xlsxName;
  const ok = await appConfirm(tf("files.browserDownloadConfirm", { name: dlName }));
  if (!ok) return null;
  await saveAsDownload(dlName, snapshot);
  return { kind: "downloaded", name: dlName };
}

export async function saveAsDownload(filename: string, snapshot: any) {
  const buf = await snapshotToXlsx(snapshot);
  const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename.replace(/\.(csv|xlsx)$/i, "") + ".xlsx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- 导出 CSV（当前工作表，2026-11 daily 功能） ---------- */

/** 按工作表导出 CSV：从快照里只取指定表（按名称，省略时取第一张），其余表不动也不丢。
 *  显示值 / 引号换行转义 / UTF-8 BOM 全部复用 snapshotToCsv（传入单表视图绕开它的多表拒绝）。
 *  找不到该表或工作簿没有表时抛错。 */
export function sheetToCsv(snapshot: any, sheetName?: string): string {
  const sheets = snapshotSheets(snapshot);
  if (!sheets.length) throw new Error(t("files.noSheets"));
  const hit = sheetName ? sheets.find((sd: any) => String(sd?.name ?? "") === sheetName) : sheets[0];
  if (!hit) throw new Error(tf("files.sheetNotFound", { name: sheetName ?? "" }));
  return snapshotToCsv({ ...snapshot, sheetOrder: [hit.id], sheets: [hit] });
}

/** 导出一个 HTML 页面为独立文件：Tauri 走对话框 + plugin-fs（同 CSV 导出一条路径）；浏览器走 File System Access / 下载。取消返回 null */
export async function exportHtmlFile(htmlText: string, suggestedName = "page.html"): Promise<SaveAsResult | null> {
  const bytes = new TextEncoder().encode(htmlText);
  if (isTauri) {
    const dialog = await tauriMod("plugin-dialog");
    const path: string | null = await dialog.save({
      defaultPath: suggestedName.endsWith(".html") ? suggestedName : suggestedName + ".html",
      filters: [{ name: "HTML", extensions: ["html"] }],
    });
    if (!path) return null;
    const name = path.split(/[\\/]/).pop() || suggestedName;
    const fs = await tauriMod("plugin-fs");
    const tmp = path + ".sheetpi.tmp";
    try {
      await fs.writeFile(tmp, bytes);
      await fs.rename(tmp, path);
    } catch (e) {
      try { await fs.remove?.(tmp); } catch { /* ignore */ }
      throw e;
    }
    return { kind: "saved", name, ref: { name, path } };
  }
  if (typeof (window as any).showSaveFilePicker === "function") {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName,
        types: [{ description: "HTML", accept: { "text/html": [".html"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return { kind: "saved", name: handle.name, ref: { name: handle.name, handle } };
    } catch (e: any) {
      if (e?.name === "AbortError") return null;
      // e2e #7：NotAllowedError（选择器被拒/无用户手势）≠ 用户取消——如实抛错给回执
      if (e?.name === "NotAllowedError") {
        const err = new Error("需要文件系统授权（浏览器拒绝了文件选择器）：可在页面内手动操作或改用桌面版");
        err.name = "SheetPiPermissionError";   // typed 错误类别——消费方按 name 判定，不再耦合中文文案
        throw err;
      }
      throw e;
    }
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { kind: "downloaded", name: suggestedName };
}

/** 导出一份 CSV 文件：Tauri 走对话框 + plugin-fs（与写回同一条路径：临时文件 + rename），
 *  浏览器优先 File System Access，不支持时确认后下载。用户取消返回 null。 */
export async function exportCsvFile(csvText: string, suggestedName = t("files.defaultSheetName")): Promise<SaveAsResult> {
  const bytes = new TextEncoder().encode(csvText);
  if (isTauri) {
    const dialog = await tauriMod("plugin-dialog");
    const path: string | null = await dialog.save({
      defaultPath: suggestedName,
      filters: [{ name: t("files.csvFilter"), extensions: ["csv"] }],
    });
    if (!path) return null;
    const name = path.split(/[\\/]/).pop() || suggestedName;
    const fs = await tauriMod("plugin-fs");
    // 与 writeFileRef 相同的非原子覆盖：先写临时文件，再 rename，写坏时保留原文件
    const tmp = `${path}.sheetpi.tmp`;
    try {
      await fs.writeFile(tmp, bytes);
      await fs.rename(tmp, path);
    } catch (e) {
      try { await fs.remove?.(tmp); } catch { /* ignore */ }
      throw e;
    }
    return { kind: "saved", name, ref: { name, path } };
  }
  if (typeof (window as any).showSaveFilePicker === "function") {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName,
        types: [{ description: t("files.csvFilter"), accept: { "text/csv": [".csv"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return { kind: "saved", name: handle.name, ref: { name: handle.name, handle } };
    } catch (e: any) {
      if (e?.name === "AbortError") return null; // 用户取消，不算失败
      console.warn(t("files.savePickerFallback"), e);
    }
  }
  const ok = await appConfirm(tf("files.browserDownloadConfirmCsv", { name: suggestedName }));
  if (!ok) return null;
  const blob = new Blob([bytes], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = suggestedName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return { kind: "downloaded", name: suggestedName };
}

/* ---------- Σ 自动求和的目标推断（纯函数；放在 files.ts 是因为 Node 测试只能引轻量模块） ---------- */

export interface AutoSumTarget { row: number; col: number; formula: string }

/** 底栏 Σ 按钮的写入位置推断。
 *  规则（与 Excel 的自动求和对齐）：
 *  · 默认放选区下方——每个列一个 =SUM(该列选区)；
 *  · 单行选区放右侧——一个 =SUM(整行选区)；
 *  · 多行选区下方第一排全部被占用时，改放右侧——每行一个 =SUM(该行选区)；
 *  · 目标格已有内容时沿同方向再往后找（最多 5 格），仍找不到该目标就整体放弃返回 null（调用方提示，绝不覆盖）。 */
export function autoSumTargets(
  ir: { startRow: number; endRow: number; startColumn: number; endColumn: number },
  isOccupied: (row: number, col: number) => boolean,
): AutoSumTarget[] | null {
  const cl = (n: number) => { let s = ""; n += 1; while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); } return s; };
  const a1 = (row: number, col: number) => `${cl(col)}${row + 1}`;
  const MAX_TRY = 5;
  const singleRow = ir.endRow === ir.startRow;
  const colFormula = (c: number) => `=SUM(${a1(ir.startRow, c)}:${a1(ir.endRow, c)})`;
  const rowFormula = (r: number) => `=SUM(${a1(r, ir.startColumn)}:${a1(r, ir.endColumn)})`;
  const tryRight = (): AutoSumTarget[] | null => {
    const out: AutoSumTarget[] = [];
    if (!singleRow && ir.startColumn === ir.endColumn) {
      // 单列选区右侧兜底：只在最后一行右侧放一个整列区域的合计，而不是每行一个碎公式
      for (let k = 1; k <= MAX_TRY; k++) {
        const c = ir.endColumn + k;
        if (!isOccupied(ir.endRow, c)) { out.push({ row: ir.endRow, col: c, formula: colFormula(ir.startColumn) }); return out; }
      }
      return null;
    }
    for (let r = ir.startRow; r <= ir.endRow; r++) {
      let placed = false;
      for (let k = 1; k <= MAX_TRY; k++) {
        const c = ir.endColumn + k;
        if (!isOccupied(r, c)) { out.push({ row: r, col: c, formula: rowFormula(r) }); placed = true; break; }
      }
      if (!placed) return null;
    }
    return out;
  };
  const tryBelow = (): AutoSumTarget[] | null => {
    const out: AutoSumTarget[] = [];
    for (let c = ir.startColumn; c <= ir.endColumn; c++) {
      let placed = false;
      for (let k = 1; k <= MAX_TRY; k++) {
        const r = ir.endRow + k;
        if (!isOccupied(r, c)) { out.push({ row: r, col: c, formula: colFormula(c) }); placed = true; break; }
      }
      if (!placed) return null;
    }
    return out;
  };
  const singleCell = singleRow && ir.startColumn === ir.endColumn;
  if (singleCell) return tryBelow() ?? tryRight();
  if (singleRow) return tryRight() ?? tryBelow();
  // 多行选区：紧邻下方有一格被占用就按 Excel 习惯整体改放右侧（每行一个）；
  // 下方全空才走下方（每列一个）。绝不覆盖已有内容。
  let belowBlocked = false;
  for (let c = ir.startColumn; c <= ir.endColumn; c++) {
    if (isOccupied(ir.endRow + 1, c)) { belowBlocked = true; break; }
  }
  return belowBlocked ? tryRight() : tryBelow();
}

function snapshotSheets(snapshot: any): any[] {
  return Array.isArray(snapshot?.sheets) ? snapshot.sheets : Object.values(snapshot?.sheets ?? {});
}

/* ---------- 数字格式 → 显示文本（CSV 写回用） ---------- */

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** 按分号拆分格式段（正数;负数;零;文本），引号和转义里的分号不算分隔符 */
function splitFormatSections(pattern: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '"') {
      const j = pattern.indexOf('"', i + 1);
      cur += pattern.slice(i, j < 0 ? pattern.length : j + 1);
      i = j < 0 ? pattern.length : j;
    } else if (ch === "\\" && i + 1 < pattern.length) {
      cur += pattern.slice(i, i + 2);
      i++;
    } else if (ch === ";") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** 去掉 [Red] / [<=100] / [$¥-804] 这类修饰；货币符号单独取出来 */
function stripFormatDecorations(section: string): { body: string; currency: string } {
  let currency = "";
  const body = section.replace(/\[([^\]]*)\]/g, (_all, inner: string) => {
    if (inner.startsWith("$")) {
      const sym = inner.slice(1).replace(/\\/g, "");
      const cut = sym.search(/-[0-9A-Fa-f]{1,8}$/);
      currency = cut >= 0 ? sym.slice(0, cut) : sym;
      return "";
    }
    // [h] / [mm] / [ss] 是“累计时间”，当普通时/分/秒处理（跨 24 小时不精确，可接受）
    if (/^[hms]+$/i.test(inner)) return inner.slice(0, 2);
    return "";
  });
  return { body, currency };
}

/** 取格式里的字面量：引号内文字、转义字符；`_x`（占位空白）和 `*x`（填充）跳过 */
function formatLiteral(s: string): string {
  let out = "";
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (ch === '"') {
      const j = s.indexOf('"', i + 1);
      out += s.slice(i + 1, j < 0 ? s.length : j);
      i = j < 0 ? s.length : j + 1;
    } else if (ch === "\\" && i + 1 < s.length) { out += s[i + 1]; i += 2; }
    else if ((ch === "_" || ch === "*") && i + 1 < s.length) { i += 2; }
    else { out += ch; i++; }
  }
  return out;
}

/** 日期/时间格式：只要出现 y/d/h/s 且没有数值骨架就按日期解释（单独的 m 是月份） */
function isDateFormat(body: string): boolean {
  const bare = body.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/_.|\*./g, "");
  if (/[0#?]/.test(bare)) return false;
  return /[ydhs]/i.test(bare);
}

function serialParts(serial: number) {
  // 序列号是“无时区”的日期时间，必须按 UTC 取分量（45292 = 2024-01-01 00:00:00）
  const d = new Date(Math.round((serial - 25569) * 86400000));
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(),
    h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), ms: d.getUTCMilliseconds(),
  };
}

function formatDateValue(serial: number, body: string): string {
  const p = serialParts(serial);
  const ampm = /AM\/PM|A\/P/i.test(body);
  let out = "";
  const pad2 = (n: number) => String(n).padStart(2, "0");
  /** m/mm 紧邻冒号时是分钟（hh:mm、mm:ss、h:mm AM/PM），否则是月份（yyyy-mm-dd、mm/dd/yyyy） */
  const isMinute = (at: number, len: number) => body[at - 1] === ":" || body[at + len] === ":";
  for (let i = 0; i < body.length;) {
    const ch = body[i];
    if (ch === '"') {
      const j = body.indexOf('"', i + 1);
      out += body.slice(i + 1, j < 0 ? body.length : j);
      i = j < 0 ? body.length : j + 1;
      continue;
    }
    if (ch === "\\" && i + 1 < body.length) { out += body[i + 1]; i += 2; continue; }
    if ((ch === "_" || ch === "*") && i + 1 < body.length) { i += 2; continue; }
    const rest = body.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^(AM\/PM|A\/P)/i.exec(rest))) {
      const short = m[0].length === 3;
      out += p.h < 12 ? (short ? "A" : "AM") : (short ? "P" : "PM");
      i += m[0].length;
    } else if ((m = /^yyyy/i.exec(rest))) { out += String(p.y).padStart(4, "0"); i += 4; }
    else if ((m = /^yy/i.exec(rest))) { out += pad2(p.y % 100); i += 2; }
    else if ((m = /^mmmm/i.exec(rest))) { out += MONTH_FULL[p.mo - 1] ?? ""; i += 4; }
    else if ((m = /^mmm/i.exec(rest))) { out += MONTH_ABBR[p.mo - 1] ?? ""; i += 3; }
    else if ((m = /^mm/i.exec(rest))) { out += pad2(isMinute(i, 2) ? p.mi : p.mo); i += 2; }
    else if ((m = /^m/i.exec(rest))) { out += String(isMinute(i, 1) ? p.mi : p.mo); i += 1; }
    else if ((m = /^dddd/i.exec(rest))) { out += WEEKDAY_FULL[p.wd] ?? ""; i += 4; }
    else if ((m = /^ddd/i.exec(rest))) { out += WEEKDAY_ABBR[p.wd] ?? ""; i += 3; }
    else if ((m = /^dd/i.exec(rest))) { out += pad2(p.d); i += 2; }
    else if ((m = /^d/i.exec(rest))) { out += String(p.d); i += 1; }
    else if ((m = /^hh/i.exec(rest))) { out += pad2(ampm ? (p.h % 12 || 12) : p.h); i += 2; }
    else if ((m = /^h/i.exec(rest))) { out += String(ampm ? (p.h % 12 || 12) : p.h); i += 1; }
    else if ((m = /^ss/i.exec(rest))) { out += pad2(p.s); i += 2; }
    else if ((m = /^s/i.exec(rest))) { out += String(p.s); i += 1; }
    else if ((m = /^0+/.exec(rest))) { out += String(p.ms).padStart(3, "0").slice(0, m[0].length); i += m[0].length; }
    else if (ch === "@") { i++; }
    else { out += ch; i++; }
  }
  return out;
}

function formatNumericValue(value: number, body: string, currency: string): string | null {
  const start = body.search(/[0#?]/);
  if (start < 0) return null;
  let end = start;
  while (end < body.length && /[0#?,.Ee+]/.test(body[end])) end++;
  const skeleton = body.slice(start, end);
  if (/[Ee]/.test(skeleton)) return null; // 科学计数（0.00E+00）：不支持，保留原始值
  const percent = /%/.test(body);
  const prefix = formatLiteral(body.slice(0, start));
  const suffix = formatLiteral(body.slice(end));
  const dot = skeleton.indexOf(".");
  const intPart = dot < 0 ? skeleton : skeleton.slice(0, dot);
  const fracPart = dot < 0 ? "" : skeleton.slice(dot + 1);
  const grouping = intPart.includes(",");
  const maxFrac = Math.min(10, fracPart.replace(/[^0#?]/g, "").length);
  const minFrac = fracPart.replace(/[^0]/g, "").length;
  const n = percent ? value * 100 : value;
  let s = n.toFixed(maxFrac);
  if (maxFrac > minFrac) {
    const [ip, fp = ""] = s.split(".");
    let f = fp.replace(/0+$/, "");
    while (f.length < minFrac) f += "0";
    s = f ? `${ip}.${f}` : ip;
  }
  if (grouping) {
    const [ip, fp] = s.split(".");
    const neg = ip.startsWith("-");
    const digits = neg ? ip.slice(1) : ip;
    s = `${neg ? "-" : ""}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${fp !== undefined ? "." + fp : ""}`;
  }
  const pre = currency && !prefix.includes(currency) ? currency + prefix : prefix;
  return pre + s + suffix;
}

/** Excel 数字格式代码 → 显示文本；格式不支持或不需要转换（General/文本）时返回 null，调用方写原始值。 */
export function numberFormatToDisplay(value: number, pattern: string): string | null {
  if (typeof value !== "number" || !isFinite(value)) return null;
  const raw = String(pattern ?? "").trim();
  if (!raw || /^general$/i.test(raw) || /^@+$/.test(raw)) return null;
  const sections = splitFormatSections(raw);
  let body: string, n = value;
  if (value > 0 || sections.length === 1) body = sections[0];
  else if (value < 0) { body = sections[1] ?? sections[0]; n = Math.abs(value); }
  else body = sections[2] ?? sections[0];
  const { body: clean, currency } = stripFormatDecorations(body);
  const text = isDateFormat(clean) ? formatDateValue(n, clean) : formatNumericValue(n, clean, currency);
  return text === null || text === "" ? null : text;
}

/** 单元格样式里的数字格式。快照的 styles 是 Record<id, style>（转换）或数组（Univer 默认），s 也可能内联对象 */
function styleOf(s: any, styles: any): any {
  if (s === undefined || s === null) return null;
  if (typeof s === "string") {
    if (styles && !Array.isArray(styles)) return styles[s] ?? null;
    const m = s.match(/^default(\d+)$/);
    if (m && Array.isArray(styles)) return styles[Number(m[1])] ?? null;
    return null;
  }
  if (typeof s === "number") return Array.isArray(styles) ? styles[s] ?? null : null;
  return s;
}

function cellNumberFormat(cell: any, styles: any): string | null {
  const st = styleOf(cell?.s, styles);
  const p = st?.n?.pattern ?? st?.numberFormat?.pattern;
  return typeof p === "string" && p ? p : null;
}

/** 单表快照 → CSV 文本。CSV 无法承载多表/样式/公式；多表直接拒绝，避免静默丢数据。
 *  数值按单元格的数字格式写成显示值（日期 2024-01-01、百分比 12.50%、千分位 1,234,567.89），
 *  与 Excel 自己导出 CSV 的行为一致；快照里没有格式信息时退回原始值。
 *  protectFormulaText（默认开）：文本以 = + - @ 开头时加前导单引号，避免 Excel 打开后当公式执行（CSV 注入）。
 *  写回用户原有的 CSV 文件时传 false，否则会把文件里的原文改掉。 */
export function snapshotToCsv(snapshot: any, opts: { protectFormulaText?: boolean } = {}): string {
  const sheets = snapshotSheets(snapshot);
  if (sheets.length !== 1) {
    throw new Error(t("files.csvSingleSheetOnly"));
  }
  const sd: any = sheets[0] ?? {};
  const cellData: any = sd.cellData ?? {};
  const styles: any = snapshot?.styles ?? sd.styles ?? {};
  let maxRow = -1, maxCol = -1;
  for (const rk of Object.keys(cellData)) {
    const row = Number(rk);
    for (const ck of Object.keys(cellData[rk] ?? {})) {
      maxRow = Math.max(maxRow, row);
      maxCol = Math.max(maxCol, Number(ck));
    }
  }
  if (maxRow < 0 || maxCol < 0) return "\uFEFF";
  const esc = (v: string) => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  const rows: string[] = [];
  for (let r = 0; r <= maxRow; r++) {
    const cols: string[] = [];
    for (let c = 0; c <= maxCol; c++) {
      const cell = cellData?.[r]?.[c];
      const raw = cell && typeof cell === "object" ? cell.v : cell;
      if (raw === null || raw === undefined) { cols.push(""); continue; }
      if (typeof raw === "boolean") { cols.push(raw ? "TRUE" : "FALSE"); continue; }
      if (typeof raw === "number") {
        const pattern = cell && typeof cell === "object" ? cellNumberFormat(cell, styles) : null;
        const shown = pattern ? numberFormatToDisplay(raw, pattern) : null;
        cols.push(esc(shown ?? String(raw)));
        continue;
      }
      const text = String(raw);
      const guarded = opts.protectFormulaText !== false && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
      cols.push(esc(guarded));
    }
    rows.push(cols.join(","));
  }
  return "\uFEFF" + rows.join("\r\n");
}

/* ---------- CSV ---------- */

/** CSV 文本 → 数值：只做无损转换；编号/前导零/长数字/空白一律保留文本 */
export function csvCellToNumber(v: string): number | null {
  if (v === "" || v.trim() !== v) return null;
  let body = v;
  let neg = false;
  if (body.startsWith("-")) { neg = true; body = body.slice(1); }
  if (/^0\d/.test(body)) return null; // 007 / 00123 / 00.5
  let digits = body.replace(/[.,]/g, "");
  if (digits.length >= 16) return null; // 超过双精度可靠范围
  let n: number;
  if (/^\d+$/.test(body)) {
    if (body.length >= 11) return null; // 手机号/订单号/身份证
    n = Number(body);
  } else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(body)) {
    n = Number(body.replace(/,/g, ""));
  } else if (/^(0|[1-9]\d*)\.\d+$/.test(body)) {
    n = Number(body);
  } else return null;
  if (!isFinite(n)) return null;
  return neg ? -n : n;
}

function decodeCsv(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder("utf-16le").decode(buf);
  }
  try {
    // fatal 能识别出非法 UTF-8；国内 Excel/WPS 默认 ANSI/GBK 会走 fallback
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder("gbk").decode(buf); }
    catch { return new TextDecoder("utf-8").decode(buf); }
  }
}

/** 工作表名规范化：Excel/Univer 不允许 [ ] : * ? / \，不能以 ' 开头/结尾，最长 31 字符。
 *  CSV 文件名直接当表名会让「另存为」在导出时抛错（2024[终版]销售数据.csv）。
 *  清洗后的名字保证能通过 src/convert.ts 导出时的表名校验（字符集 + 31 字符上限 + 非空）。 */
export function safeSheetName(raw: string): string {
  let s = String(raw ?? "").replace(/\.(csv|xlsx)$/i, "");
  s = s.replace(/[[\]:*?\/\\]/g, "_").replace(/^'+|'+$/g, "").trim();
  if (!s) s = "Sheet1";
  // 31 是字符数（中文同样算 1 个字符），用 Array.from 按码点截断，避免截坏代理对；
  // 截断后可能落在空格上，再 trim 一次并兜底，保证非空且首尾不是空白
  const cut = Array.from(s).slice(0, 31).join("").trim();
  return cut || "Sheet1";
}

export function csvToSnapshot(name: string, buf: ArrayBuffer): any {
  const text = decodeCsv(buf).replace(/^\uFEFF/, "");
  const rows = parseCSV(text);
  const cellData: Record<number, Record<number, any>> = {};
  rows.forEach((row, r) => {
    row.forEach((v, c) => {
      if (v === "") return;
      const n = csvCellToNumber(v);
      cellData[r] ??= {};
      cellData[r][c] = n === null ? { v, t: 1 } : { v: n, t: 2 };
    });
  });
  const uid = "sx" + Math.random().toString(36).slice(2, 8);
  return {
    id: uid, name: uid, sheetOrder: ["csv"],
    sheets: [{ id: "csv", name: safeSheetName(name), cellData, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } }],
    styles: {},
  };
}

function parseCSV(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n") { row.push(cur); out.push(row); row = []; cur = ""; }
    else if (ch !== "\r") cur += ch;
  }
  if (cur !== "" || row.length) { row.push(cur); out.push(row); }
  return out;
}
