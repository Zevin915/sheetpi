// 文件打开/保存：双后端 —— 桌面(Tauri 原生对话框+fs) / 浏览器(File System Access + 下载兜底)
// 最近打开与崩溃备份：IndexedDB
import { snapshotToXlsx, xlsxToSnapshot } from "./convert";
import { LIMITS } from "./limits";

/** 文件引用：桌面存路径，浏览器存句柄 */
export interface FileRef {
  name: string;
  path?: string;                    // Tauri 后端
  handle?: FileSystemFileHandle;    // FSA 后端
}

export interface LargeFileInfo { cells: number; rows: number; cols: number; sheets: { name: string; rows: number; cols: number }[]; }

export interface OpenedFile {
  name: string;
  ref: FileRef;
  snapshot: any;
  large?: LargeFileInfo;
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
  if (!loader) throw new Error(`未知 Tauri 模块：${name}`);
  return (await loader()) as T;
}

function extFilter() {
  return [{ name: "表格文件", extensions: XLSX_EXT }];
}

/* ---------- IndexedDB：最近打开 + 备份 ---------- */

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const req = indexedDB.open("sheetx", 4);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("recents")) db.createObjectStore("recents", { keyPath: "name" });
      if (!db.objectStoreNames.contains("backups")) db.createObjectStore("backups");
      if (!db.objectStoreNames.contains("session")) db.createObjectStore("session");
      if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots");
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export interface RecentEntry { name: string; ref: FileRef; ts: number; }

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error ?? new Error("IndexedDB 事务中止"));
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
  } finally { db.close(); }
}

export async function removeRecent(name: string) {
  const db = await idb();
  try {
    const tx = db.transaction("recents", "readwrite");
    tx.objectStore("recents").delete(name);
    await txDone(tx);
  } finally { db.close(); }
}

/* ---------- 非活动标签快照缓存（LRU 释放内存，切换时恢复） ---------- */

export async function cacheSnapshot(key: string, snapshot: any): Promise<void> {
  const db = await idb();
  try {
    const tx = db.transaction("snapshots", "readwrite");
    tx.objectStore("snapshots").put(snapshot, key);
    await txDone(tx);
  } finally { db.close(); }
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
  } catch { /* ignore */ } finally { db.close(); }
}

/* ---------- 会话恢复（刷新后自动恢复打开的标签） ---------- */

export interface SessionDoc { name: string; ref: FileRef | null; snapshot: any; dirty?: boolean; }

function snapshotCellCount(snap: any): number {
  // 转换时写入的统计优先；没有统计时按 sheet 尺寸估算，避免对百万行做 8M 次键扫描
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

export async function saveSession(docs: SessionDoc[], activeName?: string): Promise<{ saved: number; total: number; skipped?: boolean }> {
  const db = await idb();
  const kept = docs.slice(0, 5);
  try {
    // 超大快照不写 IndexedDB，避免刷新恢复点拖慢/卡死；由上层提示一次
    const cells = kept.reduce((n, d) => n + snapshotCellCount(d.snapshot), 0);
    if (cells > LIMITS.sessionSkipCells) return { saved: 0, total: docs.length, skipped: true };
    const tx = db.transaction("session", "readwrite");
    tx.objectStore("session").put({ docs: kept, activeName, ts: Date.now() }, "open");
    await txDone(tx);
    return { saved: kept.length, total: docs.length };
  } finally { db.close(); }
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
  } finally { db.close(); }
}

/* ---------- 崩溃恢复备份 ---------- */

export interface BackupEntry { snapshot: any; name: string; ts: number; }

export async function saveBackup(snapshot: any, name: string): Promise<void> {
  const db = await idb();
  try {
    const tx = db.transaction("backups", "readwrite");
    tx.objectStore("backups").put({ snapshot, name, ts: Date.now() }, "unsaved");
    await txDone(tx);
  } finally { db.close(); }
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
  } finally { db.close(); }
}

/* ---------- 解析 ---------- */

function warnWebLarge(file: File): boolean {
  if (file.size <= LIMITS.webWarnBytes) return true;
  return window.confirm(`文件约 ${(file.size / 1024 / 1024).toFixed(1)}MB，Web 端会全量载入 Univer，可能占用大量内存。\n\n建议使用桌面版稀疏窗口，或先拆分文件。仍要用普通模式打开吗？`);
}

async function parseBuffer(name: string, buf: ArrayBuffer) {
  if (/\.csv$/i.test(name)) return csvToSnapshot(name, buf);
  return xlsxToSnapshot(buf);
}

function readFileRef(ref: FileRef): Promise<OpenedFile> {
  if (ref.handle) return readFsaHandle(ref.handle);
  if (ref.path) return readTauriPath(ref.path);
  return Promise.reject(new Error("文件引用无效"));
}

async function readTauriPath(path: string): Promise<OpenedFile> {
  const fs = await tauriMod("plugin-fs");
  const data: Uint8Array = await fs.readFile(path);
  const name = path.split("/").pop() || path;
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
          name, ref: { name, path }, snapshot: null,
          large: { cells, rows: Math.max(...info.sheets.map((s) => s.rows), 0), cols: Math.max(...info.sheets.map((s) => s.cols), 0), sheets: info.sheets },
        };
      }
    } catch { /* 预检失败则走普通加载 */ }
  }
  return { name, ref: { name, path }, snapshot: await parseBuffer(name, buf) };
}

async function readFsaHandle(handle: FileSystemFileHandle): Promise<OpenedFile> {
  const file = await handle.getFile();
  if (!warnWebLarge(file)) throw new DOMException("用户取消打开", "AbortError");
  const buf = await file.arrayBuffer();
  return { name: file.name, ref: { name: file.name, handle }, snapshot: await parseBuffer(file.name, buf) };
}

/* ---------- 打开 ---------- */

export async function openFile(): Promise<OpenedFile | null> {
  if (isTauri) {
    const dialog = await tauriMod("plugin-dialog");
    const path: string | null = await dialog.open({
      multiple: false,
      filters: [{ name: "表格文件", extensions: ["xlsx", "csv"] }],
    });
    if (!path) return null;
    return readTauriPath(path);
  }
  if (fsaSupported) {
    try {
      const [handle] = await (window as any).showOpenFilePicker({
        types: [{ description: "表格文件", accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"], "text/csv": [".csv"] } }],
        multiple: false,
      });
      return readFsaHandle(handle);
    } catch (e: any) {
      if (e?.name === "AbortError") return null;
      console.warn("showOpenFilePicker 不可用，降级为 input 选择", e);
    }
  }
  // 兜底：<input type=file>
  const file = await pickInputFile();
  if (!file) return null;
  if (!warnWebLarge(file)) return null;
  const buf = await file.arrayBuffer();
  return { name: file.name, ref: { name: file.name }, snapshot: await parseBuffer(file.name, buf) };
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

/** 处理拖拽进窗口的文件（xlsx/csv），返回可加载的快照结构 */
export async function openDroppedFiles(files: FileList | File[]): Promise<OpenedFile | null> {
  const file = Array.from(files).find((f) => /\.(xlsx|csv)$/i.test(f.name));
  if (!file) return null;
  if (!warnWebLarge(file)) return null;
  const buf = await file.arrayBuffer();
  return { name: file.name, ref: { name: file.name }, snapshot: await parseBuffer(file.name, buf) };
}

function pickInputFile(): Promise<File | null> {
  return new Promise((res) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xlsx,.csv";
    input.onchange = () => res(input.files?.[0] ?? null);
    // 现代浏览器：用户取消文件选择也要 resolve，否则打开流程会永久挂起
    input.addEventListener("cancel", () => res(null));
    input.click();
  });
}

/* ---------- 保存 ---------- */

/** 写回已关联的文件；没有 ref（input/拖拽兜底打开的）返回 false 让上层走另存为。
 *  CSV 必须写回真正的 CSV 文本；写 xlsx 二进制到 .csv 会直接毁掉原文件。 */
export async function writeFileRef(ref: FileRef, snapshot: any): Promise<boolean> {
  const csv = isCsvRef(ref);
  const bytes = csv
    ? new TextEncoder().encode(snapshotToCsv(snapshot))
    : new Uint8Array(await snapshotToXlsx(snapshot));
  if (ref.path) {
    const fs = await tauriMod("plugin-fs");
    // 非原子覆盖：先写同目录临时文件，再 rename，写坏时保留原文件
    const tmp = `${ref.path}.sheetx.tmp`;
    try {
      await fs.writeFile(tmp, bytes);
      await fs.rename(tmp, ref.path);
    } catch (e) {
      try { await fs.remove?.(tmp); } catch { /* ignore */ }
      throw e;
    }
    return true;
  }
  if (ref.handle) {
    const writable = await ref.handle.createWritable();
    await writable.write(bytes);
    await writable.close();
    return true;
  }
  return false;
}

export type SaveAsResult =
  | { kind: "saved"; name: string; ref: FileRef }   // 已写回文件（路径/句柄）
  | { kind: "downloaded"; name: string }            // 已触发浏览器下载（移动端/不安全上下文）
  | null;                                          // 用户取消

export async function saveAsNew(snapshot: any, suggestedName = "工作簿.xlsx"): Promise<SaveAsResult> {
  // 另存为永远写 xlsx；CSV 来源的 `.csv` 建议名必须改成 `.xlsx`，否则会出现 xlsx 内容 + .csv 扩展名
  const xlsxName = suggestedName.replace(/\.(csv|xlsx)$/i, "") + ".xlsx";
  if (isTauri) {
    const dialog = await tauriMod("plugin-dialog");
    const path: string | null = await dialog.save({
      defaultPath: xlsxName,
      filters: extFilter(),
    });
    if (!path) return null;
    const name = path.split("/").pop() || "工作簿.xlsx";
    const ref: FileRef = { name, path };
    const ok = await writeFileRef(ref, snapshot);
    return ok ? { kind: "saved", name, ref } : null;
  }
  if (typeof (window as any).showSaveFilePicker === "function") {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: xlsxName,
        types: [{ description: "表格文件", accept: { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"] } }],
      });
      const bytes = new Uint8Array(await snapshotToXlsx(snapshot));
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return { kind: "saved", name: handle.name, ref: { name: handle.name, handle } };
    } catch (e: any) {
      if (e?.name === "AbortError") return null; // 用户取消，不算失败
      console.warn("showSaveFilePicker 调用失败，降级为下载", e);
    }
  }
  // 无 FSA（http 非安全上下文 / 手机浏览器）：明确询问再下载，绝不静默下载
  const dlName = xlsxName;
  const ok = typeof window.confirm === "function" &&
    window.confirm(`当前环境（浏览器）不支持选择保存位置。\n点「确定」下载 ${dlName} 到本地下载文件夹；\n取消则不做任何操作（数据仍保留在页面中）。`);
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

function snapshotSheets(snapshot: any): any[] {
  return Array.isArray(snapshot?.sheets) ? snapshot.sheets : Object.values(snapshot?.sheets ?? {});
}

/** 单表快照 → CSV 文本。CSV 无法承载多表/样式/公式；多表直接拒绝，避免静默丢数据。 */
export function snapshotToCsv(snapshot: any): string {
  const sheets = snapshotSheets(snapshot);
  if (sheets.length !== 1) {
    throw new Error("CSV 只能保存一张工作表；请用「另存为」保存为 xlsx");
  }
  const sd: any = sheets[0] ?? {};
  const cellData: any = sd.cellData ?? {};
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
      cols.push(esc(String(raw)));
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
    sheets: [{ id: "csv", name: name.replace(/\.csv$/i, ""), cellData, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } }],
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
