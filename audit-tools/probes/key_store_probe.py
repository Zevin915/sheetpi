#!/usr/bin/env python3
"""DeepSeek Key 的本地保存（2026-11-27，用户在打包的桌面版里遇到「SheetPi 想要使用你储存在钥匙串的…」系统提示之后）。

背景：网页版把加密密钥做成不可导出的 CryptoKey 存进 IndexedDB。WKWebView 会把持久化的 CryptoKey 用一把放在
系统钥匙串里的主密钥包起来；应用没有正式签名时每次重新打包签名都会变，系统认不出是同一个应用，于是每次启动
读取保存的 Key 都弹钥匙串提示，用户一拒绝 Key 就读不出来。
现在桌面版（页面上有 __TAURI_INTERNALS__）把加密密钥的原始字节当普通数据存进 IndexedDB，用时才在内存里导入成
CryptoKey，全程不碰钥匙串；旧版留下的“钥匙串版”存档启动时丢掉（只按键名删，不读内容）。

做法：先按网页模式验证原路径没变；再用 CDP 往页面里预先注入一个 __TAURI_INTERNALS__ 桩并刷新，模拟桌面壳，
验证桌面路径。Chromium 里没有钥匙串，“不碰钥匙串”用“没有读取过持久化的 CryptoKey 记录”来代表
（拦截 IDBObjectStore.prototype.get，记录被读取的键名）。

运行（dev server 在 5188）：
    SHEETPI_URL=http://localhost:5188/ .venv/bin/python3 audit-tools/probes/key_store_probe.py
结果里每个布尔值都是断言（true = 通过）；有 false 时退出码为 1。以 _ 开头的键是原始数据。
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import URL, failed_flags, launch_chrome, dispose  # noqa: E402

WEB_KEY = "sk-web-test-0000000001"
DESK_KEY = "sk-desktop-test-0000002"
V1 = "sheetpi.agent.key.v1"      # 网页版的密文
V2 = "sheetpi.agent.key.v2"      # 桌面版的密文

# 模拟桌面壳：只要页面上有 __TAURI_INTERNALS__，应用就按桌面版处理（与 src/files.ts 的 isTauri 同一个判据）
TAURI_STUB = (
    "(function () { window.__TAURI_INTERNALS__ = {"
    " invoke: function () { return Promise.reject(new Error('probe stub: no tauri')); },"
    " transformCallback: function () { return 0; }, unregisterCallback: function () {},"
    " convertFileSrc: function (p) { return p; },"
    " metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } }"
    " }; })();"
)

# 直接读写 IndexedDB 的 sheetpi-secrets / crypto（绕开 keystore 模块），用来布置和核对底层记录
IDB = r"""
const idb = (op, key, value) => new Promise((resolve, reject) => {
  const r = indexedDB.open("sheetpi-secrets", 1);
  r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("crypto")) r.result.createObjectStore("crypto"); };
  r.onerror = () => reject(r.error);
  r.onsuccess = () => {
    const db = r.result;
    const tx = db.transaction("crypto", op === "get" ? "readonly" : "readwrite");
    const st = tx.objectStore("crypto");
    const q = op === "get" ? st.get(key) : op === "put" ? st.put(value, key) : st.delete(key);
    tx.oncomplete = () => { db.close(); resolve(op === "get" ? (q.result instanceof CryptoKey ? "<<CryptoKey>>" : (q.result ?? null)) : null); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  };
});
const idbKeys = () => new Promise((resolve, reject) => {
  const r = indexedDB.open("sheetpi-secrets", 1);
  r.onsuccess = () => { const db = r.result; const tx = db.transaction("crypto", "readonly"); const q = tx.objectStore("crypto").getAllKeys();
    tx.oncomplete = () => { db.close(); resolve([...q.result].map(String)); }; tx.onerror = () => { db.close(); reject(tx.error); }; };
  r.onerror = () => reject(r.error);
});
// 指定的明文有没有出现在 localStorage 的任何值里，或 IndexedDB 的任何记录里（CryptoKey 记录读不了内容，单独用 instanceOf 标出）
const plaintextAnywhere = async (text) => {
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (String(localStorage.getItem(k)).includes(text)) return "localStorage:" + k; }
  for (const key of await idbKeys()) { const v = await idb("get", key); if (typeof v === "string" && v.includes(text)) return "indexeddb:" + key; }
  return null;
};
"""


def reload_until(send, ev, ready, timeout=40.0):
    """刷新页面并等到就绪。刷新会让正在执行的脚本上下文消失，所以先容忍几次读失败。"""
    try:
        ev("window.__PROBE_OLD__ = true; true")
    except Exception:  # noqa: BLE001
        pass
    send("Page.reload", {"ignoreCache": False})
    deadline = time.time() + timeout
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            if ev("window.__PROBE_OLD__ === undefined && (" + ready + ")"):
                time.sleep(1.2)
                return True
        except Exception:  # noqa: BLE001
            continue
    return False


READY_WEB = "typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api"
# 模拟桌面壳时应用可能因为桩不支持某些调用而不完整，只要主界面渲染出来、keystore 模块能导入就够
READY_DESK = "!!document.querySelector('.titlebar')"


def main():
    chrome, sess = launch_chrome(prefix="key-store-", window_size="1280,760")
    send, ev = sess.send, sess.ev
    out = {}
    try:
        if not sess.open_app():
            print("页面未就绪：确认 dev server 在运行")
            sys.exit(2)
        send("Page.enable")

        # ---------- 1) 网页模式：原来的路径不能变 ----------
        a = ev("(async () => {\n" + IDB + f"""
          const ks = await import("/src/keystore.ts");
          await ks.clearApiKey();
          const saved = await ks.saveApiKey("{WEB_KEY}");
          const v1 = localStorage.getItem("{V1}");
          const rec = await idb("get", "agent-key");
          const loaded = await ks.loadApiKey();
          return {{ notDesktop: ks.keyStoreIsDesktop() === false, saved, v1Present: !!v1, v1HasPlaintext: !!v1 && v1.includes("{WEB_KEY}"),
                   v2Absent: localStorage.getItem("{V2}") === null, recIsCryptoKey: rec === "<<CryptoKey>>", loaded, hasSaved: ks.hasSavedApiKey(),
                   plaintext: await plaintextAnywhere("{WEB_KEY}") }};
        """ + "\n})()")
        out["web_path_unchanged"] = all([
            a["notDesktop"], a["saved"] is True, a["v1Present"], not a["v1HasPlaintext"], a["v2Absent"], a["recIsCryptoKey"],
            a["loaded"] == WEB_KEY, a["hasSaved"] is True, a["plaintext"] is None,
        ])
        out["_web"] = a

        # ---------- 2) 模拟桌面壳：刷新后，应用启动时应当把上一步留下的“钥匙串版”存档丢掉 ----------
        ident = send("Page.addScriptToEvaluateOnNewDocument", {"source": TAURI_STUB})["identifier"]
        try:
            out["desktop_page_ready"] = reload_until(send, ev, READY_DESK)
            b = ev("(async () => {\n" + IDB + """
              const ks = await import("/src/keystore.ts");
              return { isDesktop: ks.keyStoreIsDesktop(), hasTauri: "__TAURI_INTERNALS__" in window,
                       legacyBlobGone: localStorage.getItem("sheetpi.agent.key.v1") === null,
                       legacyRecordGone: (await idb("get", "agent-key")) === null,
                       loadIsNull: (await ks.loadApiKey()) === null };
            """ + "\n})()")
            out["desktop_detected"] = b["isDesktop"] is True and b["hasTauri"] is True
            out["startup_dropsLegacyArchive"] = b["legacyBlobGone"] is True and b["legacyRecordGone"] is True and b["loadIsNull"] is True
            out["_desktop_startup"] = b

            # ---------- 3) 再布置一次旧存档：桌面路径读取时不得去读那条 CryptoKey 记录（那一步会触发钥匙串） ----------
            c = ev("(async () => {\n" + IDB + f"""
              const ks = await import("/src/keystore.ts");
              // 旧存档的样子：v1 密文 + 一条持久化的 CryptoKey 记录
              const legacyKey = await crypto.subtle.generateKey({{ name: "AES-GCM", length: 256 }}, false, ["encrypt", "decrypt"]);
              await idb("put", "agent-key", legacyKey);
              localStorage.setItem("{V1}", JSON.stringify({{ v: 1, iv: "AAAAAAAAAAAAAAAA", data: "AAAAAAAAAAAAAAAAAAAAAA==", savedAt: Date.now() }}));
              const reads = []; const origGet = IDBObjectStore.prototype.get;
              IDBObjectStore.prototype.get = function (k) {{ reads.push(String(k)); return origGet.call(this, k); }};
              let loaded; try {{ loaded = await ks.loadApiKey(); }} finally {{ IDBObjectStore.prototype.get = origGet; }}
              return {{ loaded, reads, legacyBlobGone: localStorage.getItem("{V1}") === null, legacyRecordGone: (await idb("get", "agent-key")) === null }};
            """ + "\n})()")
            out["legacy_notReturnedInDesktop"] = c["loaded"] is None
            out["legacy_droppedWithoutReadingCryptoKey"] = "agent-key" not in c["reads"] and c["legacyBlobGone"] is True and c["legacyRecordGone"] is True
            out["_desktop_legacy"] = c

            # ---------- 4) 桌面路径：保存、读取；密钥是普通字符串，不产生 CryptoKey 记录；没有明文 ----------
            d = ev("(async () => {\n" + IDB + f"""
              const ks = await import("/src/keystore.ts");
              await ks.clearApiKey();
              const saved = await ks.saveApiKey("{DESK_KEY}");
              const v2 = localStorage.getItem("{V2}");
              const rec = await idb("get", "agent-key-secret");
              return {{ saved, v2Present: !!v2, v2HasPlaintext: !!v2 && v2.includes("{DESK_KEY}"), v1Absent: localStorage.getItem("{V1}") === null,
                       secretIsPlainString: typeof rec === "string" && rec.length > 30, noCryptoKeyRecord: (await idb("get", "agent-key")) === null,
                       loaded: await ks.loadApiKey(), hasSaved: ks.hasSavedApiKey(), keys: await idbKeys(), plaintext: await plaintextAnywhere("{DESK_KEY}") }};
            """ + "\n})()")
            out["desktop_savedAndLoads"] = d["saved"] is True and d["v2Present"] is True and not d["v2HasPlaintext"] and d["v1Absent"] is True \
                and d["loaded"] == DESK_KEY and d["hasSaved"] is True
            out["desktop_nothingTouchesKeychain"] = d["secretIsPlainString"] is True and d["noCryptoKeyRecord"] is True \
                and sorted(d["keys"]) == ["agent-key-secret"]
            out["desktop_noPlaintextOnDisk"] = d["plaintext"] is None
            out["_desktop_save"] = d      # 读出来的是测试用的假 Key，原样记录

            # ---------- 5) 重启（刷新）后仍在；清除后彻底没有 ----------
            out["desktop_restart_ready"] = reload_until(send, ev, READY_DESK)
            e = ev("(async () => {\n" + IDB + """
              const ks = await import("/src/keystore.ts");
              const before = await ks.loadApiKey();
              await ks.clearApiKey();
              return { before, after: await ks.loadApiKey(), hasSaved: ks.hasSavedApiKey(), keys: await idbKeys(),
                       v1: localStorage.getItem("sheetpi.agent.key.v1"), v2: localStorage.getItem("sheetpi.agent.key.v2") };
            """ + "\n})()")
            out["desktop_survivesRestart"] = e["before"] == DESK_KEY
            out["desktop_clearRemovesEverything"] = e["after"] is None and e["hasSaved"] is False and e["keys"] == [] and e["v1"] is None and e["v2"] is None
            out["_desktop_restart"] = e
        finally:
            send("Page.removeScriptToEvaluateOnNewDocument", {"identifier": ident})
            # 回到网页模式，清掉这次留下的东西
            if reload_until(send, ev, READY_WEB):
                ev("(async () => { const ks = await import('/src/keystore.ts'); await ks.clearApiKey(); return true; })()")
    finally:
        dispose(sess)
    return out


if __name__ == "__main__":
    results = {"key_store": main()}
    for name, res in results.items():
        print(f"### {name}")
        print(json.dumps(res, ensure_ascii=False, indent=1))
    bad, total = failed_flags(results)
    print(f"\n===== {total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    sys.exit(1 if bad else 0)
