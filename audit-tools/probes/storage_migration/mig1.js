// 迁移测试 · 第 1 次启动：种“旧品牌”的数据（sheetx.* 键 + 旧 IndexedDB 库），然后退出。
// 由 src-tauri/src/test_hooks.rs 每 400ms 注入一次；自己防重复。
(function () {
  if (window.__MIG1__) return; window.__MIG1__ = true;
  const report = (o) => { try { window.__TAURI_INTERNALS__.invoke("sheetpi_test_event", { payload: JSON.stringify(o) }); } catch (e) {} };
  const withTimeout = (p, ms, tag) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout:" + tag)), ms))]);
  const ready = () => !!window.__SHEETPI__ && !!document.querySelector(".titlebar");
  (async () => {
    for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 100));
    const out = { type: "seed", origin: location.origin };
    try {
      localStorage.setItem("sheetx.ui", JSON.stringify({ theme: "dark", seeded: true }));
      localStorage.setItem("sheetx.agent.key.v2", JSON.stringify({ v: 1, iv: "AAAAAAAAAAAAAAAAAAAAAA==", data: "SEED==", savedAt: 1 }));
      localStorage.setItem("sheetx.features", JSON.stringify({ a: 1 }));
      localStorage.setItem("unrelated.key", "keep");
      out.lsSeeded = ["sheetx.ui", "sheetx.agent.key.v2", "sheetx.features", "unrelated.key"].every((k) => localStorage.getItem(k) !== null);
    } catch (e) { out.lsErr = String(e.message || e); }
    // 旧 IndexedDB 库（keystore 的旧名）。写事务必须在 onsuccess 的同步调用链里发起——放到 await 之后会变成已失效的事务、静默不提交
    try {
      const n = await withTimeout(new Promise((res, rej) => {
        const r = indexedDB.open("sheetx-secrets", 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("crypto")) r.result.createObjectStore("crypto"); };
        r.onerror = () => rej(new Error("open")); r.onblocked = () => rej(new Error("blocked"));
        r.onsuccess = () => {
          const db = r.result;
          const tx = db.transaction("crypto", "readwrite");
          tx.objectStore("crypto").put("seed-secret", "agent-key-secret");
          tx.oncomplete = () => { db.close(); res(1); };
          tx.onerror = () => { db.close(); rej(new Error("tx")); };
        };
      }), 4000, "idb");
      out.idbSeeded = n === 1;
      // 关掉连接后重新打开读回，确认真的落盘
      out.idbReadBack = await withTimeout(new Promise((res) => { const r2 = indexedDB.open("sheetx-secrets"); r2.onsuccess = () => { const db = r2.result; const q = db.transaction("crypto").objectStore("crypto").get("agent-key-secret"); q.onsuccess = () => { db.close(); res(q.result ?? null); }; q.onerror = () => { db.close(); res("ERR"); }; }; r2.onerror = () => res("ERR"); }), 3000);
      out.dbsAfter = ((await indexedDB.databases?.()) || []).map((d) => d.name).sort();
    } catch (e) { out.idbErr = String(e.message || e); }
    report(out);
  })();
})();
