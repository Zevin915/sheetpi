/**
 * IndexedDB 统一入口：带版本的 open + 「空壳库」自愈。
 *
 * 背景：`indexedDB.open(name)`（不带版本）在库不存在时会把它建成一个 v1 空库；
 * 之后各模块带相同版本号的 open 不再触发 onupgradeneeded，表永远建不出来
 * （用户机器上 sheetpi-secrets / sheetpi-chat / sheetpi-logs 就是这种 v1 空壳）。
 * 所以所有建库都必须走 openDbChecked：它先带版本打开，发现缺表就删掉空壳重建一次。
 */

export function closeQuietly(db: IDBDatabase | null | undefined): void {
  try { db?.close(); } catch { /* ignore */ }
}

export function openDbChecked(
  name: string,
  version: number,
  stores: string[],
  upgrade: (db: IDBDatabase, oldVersion: number) => void,
): Promise<IDBDatabase> {
  // heal=false 的那次是删库重建后的重试：仍缺表就直接报错，不再无限递归
  const attempt = (heal: boolean): Promise<IDBDatabase> =>
    new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const done = (db: IDBDatabase) => {
        if (settled) { closeQuietly(db); return; }   // onblocked 先 reject 过、随后才 onsuccess：别漏连接
        settled = true;
        resolve(db);
      };
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = (ev) => {
        try { upgrade(req.result, ev?.oldVersion ?? 0); }
        catch (err) {
          // 不中止的话版本照样提交，留下一颗「新版本的空壳」，下次打开还是缺表
          try { req.transaction?.abort(); } catch { /* ignore */ }
          fail(err);
        }
      };
      req.onblocked = () => fail(new Error(`IndexedDB ${name} is blocked`));
      req.onerror = () => fail(req.error ?? new Error(`IndexedDB ${name} open failed`));
      req.onsuccess = () => {
        const db = req.result;
        if (stores.every((s) => db.objectStoreNames.contains(s))) {
          db.onversionchange = () => closeQuietly(db);
          done(db);
          return;
        }
        // 空壳库（之前被不带版本的 open 建出来）：删掉按版本重建，只做一次
        closeQuietly(db);
        if (settled) return;
        if (!heal) {
          fail(new Error(`IndexedDB ${name} is missing stores [${stores.join(", ")}] even after rebuild`));
          return;
        }
        settled = true;
        const del = indexedDB.deleteDatabase(name);
        // 删除请求可能先后触发 onblocked 和 onsuccess：只重试一次，否则第二次打开的连接没人关
        let retried = false;
        const retry = () => {
          if (retried) return;
          retried = true;
          attempt(false).then(resolve, reject);
        };
        del.onsuccess = retry;
        del.onerror = () => retry();
        del.onblocked = () => retry();
      };
    });
  return attempt(true);
}
