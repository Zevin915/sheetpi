#!/usr/bin/env python3
"""QA2 独立复核 · 修3（多表小文件不再被误判大文件，且别修过头）。

- F3A：39 张 4×2 小表，在浏览器里走“快照 → xlsx → 快照 → 打开”完整链路，页面不应出现大文件提示，会话恢复点也要收下它。
- F3B：对照，真的 ≥100 万格（__stats 由转换层算出来的，Node 侧 stats_probe.ts 已验证）时提示必须出现。
- F3C：边界 499,999 / 500,000 两侧（提示只应由 500,000 触发一次）。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_fix3_ui.py
"""
import sys

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run  # noqa: E402


@probe("F3A_small39_no_notice_and_session_saved")
def _():
    return r"""
try {
const conv = await import('/src/convert.ts');
const files = await import('/src/files.ts');
const sheets = [];
for (let i = 0; i < 39; i++) {
  const cellData = { 0: { 0: C('名'), 1: C('值') } };
  for (let r = 1; r <= 3; r++) cellData[r] = { 0: C('r' + r), 1: C(r * (i + 1)) };
  sheets.push({ id: 's' + i, name: '表' + (i + 1), rowCount: 4000, columnCount: 26, cellData, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } });
}
const snap = { id: 'p39', name: 'p39', sheetOrder: sheets.map(s => s.id), sheets, styles: {} };
const buf = await conv.snapshotToXlsx(snap);
const back = await conv.xlsxToSnapshot(buf);
const stats = back.__stats;
await S.loadSnapshot(back, 'Small39.xlsx', null); await sleep(1600);
const notice = document.querySelector('.large-file-notice')?.textContent ?? null;
const activeName = S.docs().slice(-1)[0].name;
// 等恢复点落盘，看看这个大文件夹具下的“小文件”有没有被会话恢复点收下
let names = [];
for (let i = 0; i < 14; i++) { await sleep(500); names = ((await files.loadSession())?.docs ?? []).map(d => d.name); if (names.includes('Small39.xlsx')) break; }
return { bytes: buf.byteLength, stats, noticeVisible: !!notice, notice, activeName, sessionNames: names,
  inSession: names.includes('Small39.xlsx') };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("F3B_big_stats_shows_notice")
def _():
    return r"""
try {
const big = mk({ 0: { 0: C('big') } }, 'BigNotice');
big.__stats = { cells: 1040000, rows: 40000, cols: 26 };
await S.loadSnapshot(big, 'BigNotice.xlsx', null); await sleep(1400);
const notice = document.querySelector('.large-file-notice')?.textContent ?? null;
return { noticeVisible: !!notice, notice, mentionsCount: (notice ?? '').includes('1,040,000') };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("F3C_notice_boundary")
def _():
    return r"""
try {
const check = async (cells) => {
  const s = mk({ 0: { 0: C('x') } }, 'B' + cells);
  s.__stats = { cells, rows: Math.ceil(cells / 26), cols: 26 };
  await S.loadSnapshot(s, 'B' + cells + '.xlsx', null); await sleep(1000);
  return { cells, visible: !!document.querySelector('.large-file-notice') };
};
const below = await check(499999);
const at = await check(500000);
const above = await check(500001);
return { below, at, above, ok: !below.visible && at.visible && above.visible };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
