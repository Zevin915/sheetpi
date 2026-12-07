/**
 * DeepSeek API Key 的本地加密存储。
 *
 * Web：AES-GCM-256；密钥是不可导出的 CryptoKey，存在 IndexedDB；密文存 localStorage。
 * - 不是"防 XSS"的绝对安全：同一 origin 的脚本仍可调用解密；它防的是明文落盘、
 *   浏览器备份/同步泄露、以及误把 Key 写进日志。
 * - 不写 localStorage 明文，不进会话历史，不进审计。
 *
 * 桌面版（Tauri）：同样是 AES-GCM-256、密文存 localStorage，但不把 CryptoKey 存进 IndexedDB。
 * WKWebView 会把存进 IndexedDB 的 CryptoKey 用一把放在系统钥匙串里的主密钥包起来（钥匙串里的条目叫
 * “SheetPi WebCrypto Master Key”）。应用没有正式签名、每次重新打包签名都会变，系统认不出是同一个应用，
 * 每次启动读取保存的 Key 都会弹“想要使用钥匙串”的系统提示；用户一拒绝，保存的 Key 就读不出来（2026-11-27 用户实测）。
 * 所以桌面版把加密密钥的原始字节（32 字节随机数）当普通数据存进 IndexedDB，用时再导入成只在本页内存里的 CryptoKey，
 * 全程不碰系统钥匙串：配置一次后一直有效，直到在设置里点“清除”。
 * 代价：拿到这个账户下应用数据的人能还原出 Key，和把 Key 写进配置文件的桌面应用是同一个等级。
 * 旧版留下的“钥匙串版”存档读一下就会弹提示，桌面版启动时直接丢掉（升级后需要重新填一次 Key）。
 *
 * 接口失败一律静默降级为"不保存"，不影响正常使用。
 */
import { closeQuietly, openDbChecked } from "./idbHealth";

const DB_NAME = "sheetpi-secrets";
const DB_STORE = "crypto";
const KEY_ID = "agent-key";                    // Web：持久化的 CryptoKey
const SECRET_ID = "agent-key-secret";          // 桌面版：32 字节随机密钥的 base64（普通字符串，不是 CryptoKey）
const LS_KEY = "sheetpi.agent.key.v1";          // Web：密文
const LS_KEY_LOCAL = "sheetpi.agent.key.v2";    // 桌面版：密文

interface CipherBlob {
  v: 1;
  iv: string;
  data: string;
  savedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return openDbChecked(DB_NAME, 1, [DB_STORE], (db) => {
    if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDb();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readonly");
      const req = tx.objectStore(DB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    closeQuietly(db);
  }
}

async function idbPut(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    closeQuietly(db);
  }
}

async function idbDelete(key: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    closeQuietly(db);
  }
}

/** 和 files.ts 的 isTauri 同一个判据：桌面壳会在页面上放 __TAURI_INTERNALS__ */
export function keyStoreIsDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const lsKey = () => (keyStoreIsDesktop() ? LS_KEY_LOCAL : LS_KEY);

/** 桌面版：密钥的原始字节存在应用自己的数据里，每次用时导入成只在本页内存里的 CryptoKey（不存回 IndexedDB，所以不经过钥匙串） */
async function getLocalKey(): Promise<CryptoKey> {
  let b64 = await idbGet<string>(SECRET_ID);
  if (!b64) {
    b64 = toB64(crypto.getRandomValues(new Uint8Array(32)));
    await idbPut(SECRET_ID, b64);
  }
  return crypto.subtle.importKey("raw", fromB64(b64), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function getCryptoKey(): Promise<CryptoKey> {
  if (keyStoreIsDesktop()) return getLocalKey();
  const existing = await idbGet<CryptoKey>(KEY_ID);
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await idbPut(KEY_ID, key);
  return key;
}

/** 桌面版启动时丢掉旧版的“钥匙串版”存档：读它的 CryptoKey 就会触发系统钥匙串提示。
 *  只按键名删记录、不读内容，所以这一步本身不碰钥匙串 */
async function dropKeychainArchive(): Promise<void> {
  try { if (localStorage.getItem(LS_KEY)) localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
  await idbDelete(KEY_ID);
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
    localStorage.setItem(lsKey(), JSON.stringify(blob));
    return true;
  } catch {
    return false;
  }
}

export async function loadApiKey(): Promise<string | null> {
  try {
    if (keyStoreIsDesktop()) { try { await dropKeychainArchive(); } catch { /* 删不掉也不影响 */ } }
    const raw = localStorage.getItem(lsKey());
    if (!raw) return null;
    const blob = JSON.parse(raw) as CipherBlob;
    if (!blob?.iv || !blob?.data) return null;
    // 和保存时走同一个入口：桌面版不读数据库里那条 CryptoKey 记录（读它就会触发系统钥匙串）
    const ck = await getCryptoKey();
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
  try { localStorage.removeItem(LS_KEY_LOCAL); } catch { /* ignore */ }
  try { await idbDelete(KEY_ID); } catch { /* ignore */ }
  try { await idbDelete(SECRET_ID); } catch { /* ignore */ }
}

export function hasSavedApiKey(): boolean {
  try { return !!localStorage.getItem(lsKey()); } catch { return false; }
}
