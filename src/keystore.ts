/**
 * DeepSeek API Key 的本地加密存储。
 *
 * Web：AES-GCM-256；密钥是不可导出的 CryptoKey，存在 IndexedDB；密文存 localStorage。
 * - 不是"防 XSS"的绝对安全：同一 origin 的脚本仍可调用解密；它防的是明文落盘、
 *   浏览器备份/同步泄露、以及误把 Key 写进日志。
 * - 不写 localStorage 明文，不进会话历史，不进审计。
 * Tauri：后续接系统钥匙串（macOS Keychain / Windows Credential Manager），届时优先于本实现。
 *
 * 接口失败一律静默降级为"不保存"，不影响正常使用。
 */
const DB_NAME = "sheetx-secrets";
const DB_STORE = "crypto";
const KEY_ID = "agent-key";
const LS_KEY = "sheetx.agent.key.v1";

interface CipherBlob {
  v: 1;
  iv: string;
  data: string;
  savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB 不可用"));
  });
}

function idbGet<T>(key: string): Promise<T | null> {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readonly");
    const req = tx.objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve((req.result as T) ?? null);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  }));
}

function idbPut(key: string, value: unknown): Promise<void> {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  }));
}

function idbDelete(key: string): Promise<void> {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).delete(key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  }));
}

async function getCryptoKey(): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>(KEY_ID);
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await idbPut(KEY_ID, key);
  return key;
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s);
}

function fromB64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function saveApiKey(key: string): Promise<boolean> {
  const text = String(key ?? "").trim();
  if (!text) return false;
  try {
    const ck = await getCryptoKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, ck, new TextEncoder().encode(text));
    const blob: CipherBlob = { v: 1, iv: toB64(iv), data: toB64(new Uint8Array(buf)), savedAt: Date.now() };
    localStorage.setItem(LS_KEY, JSON.stringify(blob));
    return true;
  } catch {
    return false;
  }
}

export async function loadApiKey(): Promise<string | null> {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const blob = JSON.parse(raw) as CipherBlob;
    if (!blob?.iv || !blob?.data) return null;
    const ck = await idbGet<CryptoKey>(KEY_ID);
    if (!ck) return null;
    const buf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(blob.iv) }, ck, fromB64(blob.data));
    const text = new TextDecoder().decode(buf).trim();
    return text || null;
  } catch {
    return null;
  }
}

export async function clearApiKey(): Promise<void> {
  try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
  try { await idbDelete(KEY_ID); } catch { /* ignore */ }
}

export function hasSavedApiKey(): boolean {
  try { return !!localStorage.getItem(LS_KEY); } catch { return false; }
}
