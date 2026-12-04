// 迁移测试 · 第 2 次启动：应用内的 storageMigrate 应已在渲染前跑过。读新键 / 旧键 / 新库。
(function () {
  if (window.__MIG2__) return; window.__MIG2__ = true;
  const report = (o) => { try { window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", { payload: JSON.stringify(o) }); } catch (e) {} };
  const withTimeout = (p, ms, tag) => Promise.race([p, new Promise((res) => setTimeout(() => res({ TIMEOUT: tag }), ms))]);
  const ready = () => !!window.__SHEETPI__ && !!document.querySelector(".titlebar");
  (async () => {
    for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 800));   // 给迁移一点时间（它在渲染前 await，正常此时已结束）
    const out = { type: "verify", origin: location.origin };
    for (const k of ["sheetpi.ui", "sheetpi.agent.key.v2", "sheetpi.features", "unrelated.key", "sheetx.ui", "sheetx.agent.key.v2", "sheetx.features"]) out[k] = localStorage.getItem(k);
    out.allKeys = Object.keys(localStorage).sort();
    const dbs = ((await indexedDB.databases?.()) || []).map((d) => d.name);
    out.allDbs = [...dbs].sort();
    // 只 open 确实存在的库：open 一个不存在的库会把它建成空库（测试自己制造的假象）
    const readStore = (name) => withTimeout(new Promise((res) => {
      if (!dbs.includes(name)) return res({ NOT_EXIST: true });
      let r; try { r = indexedDB.open(name); } catch { return res({ ERR: "open" }); }
      r.onsuccess = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains("crypto")) { db.close(); return res({ NO_STORE: [...db.objectStoreNames] }); }
        const tx = db.transaction("crypto"); const ks = tx.objectStore("crypto").getAllKeys(); const vs = tx.objectStore("crypto").getAll();
        tx.oncomplete = () => { db.close(); res({ keys: [...(ks.result ?? [])], vals: (vs.result ?? []).map((x) => String(x)) }); };
        tx.onerror = () => { db.close(); res({ ERR: "tx" }); };
      };
      r.onerror = () => res({ ERR: String(r.error) });
      r.onupgradeneeded = () => { r.transaction.abort(); res({ CREATED_THEN_ABORTED: true }); };
    }), 4000, name);
    out.newSecrets = await readStore("sheetpi-secrets");
    out.oldSecrets = await readStore("sheetx-secrets");
    report(out);
  })();
})();
