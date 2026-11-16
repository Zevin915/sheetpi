// 文件打开/保存：双后端 —— 桌面(Tauri 原生对话框+fs) / 浏览器(File System Access + 下载兜底)
// 最近打开与崩溃备份：IndexedDB
import { snapshotToXlsx, xlsxToSnapshot } from "./convert";

/** 文件引用：桌面存路径，浏览器存句柄 */
export interface FileRef {
  name: string;
  path?: string;                    // Tauri 后端
  handle?: FileSystemFileHandle;    // FSA 后端
}

export interface OpenedFile {
  name: string;
  ref: FileRef;
  snapshot: any;
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const fsaSupported = typeof (window as any).showOpenFilePicker === "function";
/** 是否具备"写回原文件"能力（Tauri 路径 / FSA 句柄）。false 时自动保存必须静默化，否则每 15s 触发一次下载 */
export const canWriteBack = isTauri || fsaSupported;

const XLSX_EXT = ["xlsx"];

async function tauriMod<T = any>(name: string): Promise<T> {
  return (await import(/* @vite-ignore */ `@tauri-apps/${name}`)) as any;
}

function extFilter() {
  return [{ name: "表格文件", extensions: XLSX_EXT }];
}

/* ---------- IndexedDB：最近打开 + 备份 ---------- */

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const req = indexedDB.open("sheetx", 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("recents")) db.createObjectStore("recents", { keyPath: "name" });
      if (!db.objectStoreNames.contains("backups")) db.createObjectStore("backups");
      if (!db.objectStoreNames.contains("session")) db.createObjectStore("session");
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export interface RecentEntry { name: string; ref: FileRef; ts: number; }

export async function listRecents(): Promise<RecentEntry[]> {
  const db = await idb();
  return new Promise((res, rej) => {
    const req = db.transaction("recents").objectStore("recents").getAll();
    req.onsuccess = () => res(((req.result ?? []) as RecentEntry[]).sort((a, b) => b.ts - a.ts).slice(0, 10));
    req.onerror = () => rej(req.error);
  });
}

export async function addRecent(name: string, ref: FileRef) {
  const db = await idb();
  db.transaction("recents", "readwrite").objectStore("recents").put({ name, ref, ts: Date.now() });
}

export async function removeRecent(name: string) {
  const db = await idb();
  db.transaction("recents", "readwrite").objectStore("recents").delete(name);
}

/* ---------- 会话恢复（刷新后自动恢复打开的标签） ---------- */

export interface SessionDoc { name: string; ref: FileRef | null; snapshot: any; dirty?: boolean; }

export async function saveSession(docs: SessionDoc[], activeName?: string): Promise<void> {
  const db = await idb();
  await new Promise<void>((res, rej) => {
    const req = db.transaction("session", "readwrite").objectStore("session")
      .put({ docs: docs.slice(0, 5), activeName, ts: Date.now() }, "open");
    req.onsuccess = () => res();
    req.onerror = () => rej(req.error);
  });
}

export async function loadSession(): Promise<{ docs: SessionDoc[]; activeName?: string } | null> {
  const db = await idb();
  return new Promise((res, rej) => {
    const req = db.transaction("session").objectStore("session").get("open");
    req.onsuccess = () => res((req.result as any) ?? null);
    req.onerror = () => rej(req.error);
  });
}

export async function clearSession(): Promise<void> {
  const db = await idb();
  db.transaction("session", "readwrite").objectStore("session").delete("open");
}

/* ---------- 崩溃恢复备份 ---------- */

export interface BackupEntry { snapshot: any; name: string; ts: number; }

export async function saveBackup(snapshot: any, name: string): Promise<void> {
  const db = await idb();
  db.transaction("backups", "readwrite").objectStore("backups").put({ snapshot, name, ts: Date.now() }, "unsaved");
}

export async function getBackup(): Promise<BackupEntry | null> {
  const db = await idb();
  return new Promise((res, rej) => {
    const req = db.transaction("backups").objectStore("backups").get("unsaved");
    req.onsuccess = () => res((req.result as BackupEntry) ?? null);
    req.onerror = () => rej(req.error);
  });
}

export async function clearBackup(): Promise<void> {
  const db = await idb();
  db.transaction("backups", "readwrite").objectStore("backups").delete("unsaved");
}

/* ---------- 解析 ---------- */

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
  return { name, ref: { name, path }, snapshot: await parseBuffer(name, buf) };
}

async function readFsaHandle(handle: FileSystemFileHandle): Promise<OpenedFile> {
  const file = await handle.getFile();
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
  } catch {
    await removeRecent(entry.name);
    return null;
  }
}

/* ---------- 拖拽打开 ---------- */

/** 处理拖拽进窗口的文件（xlsx/csv），返回可加载的快照结构 */
export async function openDroppedFiles(files: FileList | File[]): Promise<OpenedFile | null> {
  const file = Array.from(files).find((f) => /\.(xlsx|csv)$/i.test(f.name));
  if (!file) return null;
  const buf = await file.arrayBuffer();
  return { name: file.name, ref: { name: file.name }, snapshot: await parseBuffer(file.name, buf) };
}

function pickInputFile(): Promise<File | null> {
  return new Promise((res) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xlsx,.csv";
    input.onchange = () => res(input.files?.[0] ?? null);
    input.click();
  });
}

/* ---------- 保存 ---------- */

/** 写回已关联的文件；没有 ref（input/拖拽兜底打开的）返回 false 让上层走另存为 */
export async function writeFileRef(ref: FileRef, snapshot: any): Promise<boolean> {
  const bytes = new Uint8Array(await snapshotToXlsx(snapshot));
  if (ref.path) {
    const fs = await tauriMod("plugin-fs");
    await fs.writeFile(ref.path, bytes);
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
  if (isTauri) {
    const dialog = await tauriMod("plugin-dialog");
    const path: string | null = await dialog.save({
      defaultPath: suggestedName,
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
        suggestedName,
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
  const dlName = suggestedName.replace(/\.(csv|xlsx)$/i, "") + ".xlsx";
  const ok = typeof window.confirm === "function" &&
    window.confirm(`当前环境（浏览器）不支持选择保存位置。\n点「确定」下载 ${dlName} 到本地下载文件夹；\n取消则不做任何操作（数据仍保留在页面中）。`);
  if (!ok) return null;
  await saveAsDownload(suggestedName, snapshot);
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

/* ---------- CSV ---------- */

function csvToSnapshot(name: string, buf: ArrayBuffer): any {
  const text = new TextDecoder("utf-8").decode(buf).replace(/^\uFEFF/, "");
  const rows = parseCSV(text);
  const cellData: Record<number, Record<number, any>> = {};
  rows.forEach((row, r) => {
    row.forEach((v, c) => {
      const n = Number(v.replace(/,/g, ""));
      const cell: any = v === "" ? {} : { v: v !== "" && !isNaN(n) && /^[\d,.\s-]+$/.test(v) ? n : v };
      if (cell.v !== undefined) (cellData[r] ??= {})[c] = cell;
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
