#!/usr/bin/env python3
"""端到端验证“改名后的存储迁移”（2026-12-04）。

在真实桌面测试包（WKWebView，origin = tauri://localhost，和正式包同条件）里：
  第 1 次启动：种旧品牌数据（localStorage 的 sheetx.* 键 + 旧 IndexedDB 库 sheetx-secrets）→ 退出
  第 2 次启动：应用内 src/storageMigrate.ts 应在渲染前跑过 → 核对新键有值、旧键已删、新库有数据、无关键没动

隔离：CFFIXED_USER_HOME 指向临时目录，不碰用户真实数据。
用法：先打测试钩子包（VITE_SHEETPI_TEST_HOOKS=1 pnpm tauri build --features test-hooks），再
     .venv/bin/python3 audit-tools/probes/storage_migration/mig_e2e.py
产物：audit-tools/probes/storage_migration/{mig1.js,mig2.js,mig_e2e.py}
"""
import json, os, subprocess, sys, tempfile, time, shutil
from pathlib import Path

# 仓库根 = 本文件往上四级（audit-tools/probes/storage_migration/ → 根）
_REPO = Path(__file__).resolve().parents[3]
APP = Path(os.environ.get("SHEETPI_APP") or str(_REPO / "src-tauri/target-release/release/bundle/macos/SheetPi.app"))
BIN = APP / "Contents/MacOS/sheetpi"
HERE = Path(__file__).parent


def run_once(data_dir: Path, script: Path, tag: str, wait_s: int = 90) -> dict:
    out_file = data_dir / f"out-{tag}.jsonl"
    env = dict(os.environ)
    env.update({"CFFIXED_USER_HOME": str(data_dir), "SHEETPI_TEST_SCRIPT": str(script), "SHEETPI_TEST_OUT": str(out_file)})
    proc = subprocess.Popen([str(BIN)], env=env, cwd=str(APP / "Contents/MacOS"), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    rec = None
    deadline = time.time() + wait_s
    while time.time() < deadline and rec is None:
        time.sleep(0.5)
        if out_file.exists():
            for line in out_file.read_text(encoding="utf-8").splitlines():
                try:
                    o = json.loads(line)
                except Exception:
                    continue
                if o.get("type") in ("seed", "verify"):
                    rec = o
    time.sleep(2)
    proc.terminate()
    try:
        proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        proc.kill()
    return rec or {}


def main() -> int:
    if not BIN.exists():
        sys.exit(f"测试包不存在：{BIN}")
    data_dir = Path(tempfile.mkdtemp(prefix="sheetpi-mig-"))
    try:
        seed = run_once(data_dir, HERE / "mig1.js", "1")
        print("第 1 次启动（种旧数据）:", json.dumps(seed, ensure_ascii=False))
        verify = run_once(data_dir, HERE / "mig2.js", "2")
        print("第 2 次启动（核对）:", json.dumps(verify, ensure_ascii=False))
        ok = lambda c, m: print(("  ✅ " if c else "  ❌ ") + m)
        v = verify
        ok(bool(seed.get("lsSeeded")), "第 1 次启动种下了 localStorage 旧键")
        stray = [x for x in (seed.get("dbsAfter") or []) if x.startswith("sheetx") and x != "sheetx-secrets"]
        ok(not stray, "第 1 次启动没有凭空建出旧的空库" + ("（多出: %s）" % stray if stray else ""))
        ok(v.get("sheetpi.ui") is not None and "seeded" in str(v.get("sheetpi.ui")), "sheetx.ui → sheetpi.ui（值保留）")
        ok(v.get("sheetpi.agent.key.v2") is not None and "SEED" in str(v.get("sheetpi.agent.key.v2")), "sheetx.agent.key.v2 → sheetpi.agent.key.v2（Key 密文保留）")
        ok(v.get("sheetpi.features") is not None, "sheetx.features → sheetpi.features")
        ok(v.get("sheetx.ui") is None and v.get("sheetx.agent.key.v2") is None and v.get("sheetx.features") is None, "旧键已删除")
        ok(v.get("unrelated.key") == "keep", "无关键没被碰")
        # IndexedDB：旧库的记录应合并进新库——种子 key=agent-key-secret（值 "seed-secret"）要出现在新库；旧库删除
        store = v.get("newSecrets") or {}
        keys, vals = store.get("keys", []), store.get("vals", [])
        old = v.get("oldSecrets") or {}
        if not seed.get("idbSeeded") or seed.get("idbReadBack") != "seed-secret":
            ok(False, f"测试自身没种下 IndexedDB（readBack={seed.get('idbReadBack')} err={seed.get('idbErr')}）")
        elif "agent-key-secret" in keys and "seed-secret" in vals and old.get("NOT_EXIST"):
            ok(True, "IndexedDB：旧库记录合并进新库（种子值 seed-secret 在新库里）")
            ok(True, "旧库 sheetx-secrets 已删除（全部处理完才删）")
        else:
            ok(False, f"IndexedDB 合并不符合预期：keys={keys} vals={vals} old={json.dumps(old, ensure_ascii=False)[:80]} dbs={v.get('allDbs')}")
    finally:
        shutil.rmtree(data_dir, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
