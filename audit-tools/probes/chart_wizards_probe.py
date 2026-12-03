#!/usr/bin/env python3
"""图表 / 汇总向导「标题行」修复探针（静音）。

验证（2026-11-25）：
  1. 带合并大标题的选区：chart-create 建出的图表分类是真表头、系列数正确、标题取大标题（读模型数据核对）。
  2. 同样数据去掉标题行：建出的图表与改动前一致（回归，对比 before/after 两次运行的结果）。
  3. 日期格式列做分类的默认行为没变（分类是显示日期、数值列是销售额）。
  4. 汇总表向导：字段名是真表头名（读弹层 DOM + __SHEETPI_CHART__ 钩子）。
  5. 汇总表向导的类型徽标与「第一行不是表头」警告也跳过标题行（summary_type_flags）。
  6. 截图：带标题行的默认图表、组合图（柱 + 线都开数据标签）。

运行（dev server 已在本工作副本 5193 端口启动）：
    CHART_WIZARDS_PHASE=before SHEETPI_URL=http://localhost:5193/ \
        PROBE_OUT=audit-tools/.work/out/chart-wizards-before \
        /Users/hz/project/xlsx/sheetpi/.venv/bin/python3 audit-tools/probes/chart_wizards_probe.py
    CHART_WIZARDS_PHASE=after  ... 同上（源码改完、Vite 刷新后）
"""
import base64
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import ROOT, probe, PROBES, run, js  # noqa: E402

PHASE = os.environ.get("CHART_WIZARDS_PHASE", "after")
SHOTS = ROOT / "evidence" / "screenshots" / "chart-wizards"


def save_shot(send, name):
    path = SHOTS / f"{PHASE}-{name}.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(base64.b64decode(send("Page.captureScreenshot", {"format": "png"})["data"]))
    return str(path)


# 带合并大标题的选区：A1:C1 合并，值只在左上角；第 2 行才是表头（探针体是语句，由 js() 包成 IIFE）
TITLED_SNAP = r"""
const snapDef = {
  id: 't1', name: '带标题', sheetOrder: ['s1'],
  styles: {
    h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } },
    t: { bl: 1, fs: 14 },
    m: { n: { pattern: '#,##0' } },
  },
  sheets: { s1: { id: 's1', name: '销售', rowCount: 200, columnCount: 12,
    cellData: {
      0: { 0: { v: '2024 年销售汇总', t: 1, s: 't' } },
      1: { 0: { v: '月份', t: 1, s: 'h' }, 1: { v: '销售额', t: 1, s: 'h' }, 2: { v: '利润', t: 1, s: 'h' } },
      2: { 0: { v: '1月', t: 1 }, 1: { v: 120, t: 2, s: 'm' }, 2: { v: 30, t: 2, s: 'm' } },
      3: { 0: { v: '2月', t: 1 }, 1: { v: 200, t: 2, s: 'm' }, 2: { v: 60, t: 2, s: 'm' } },
      4: { 0: { v: '3月', t: 1 }, 1: { v: 150, t: 2, s: 'm' }, 2: { v: 45, t: 2, s: 'm' } },
      5: { 0: { v: '4月', t: 1 }, 1: { v: 180, t: 2, s: 'm' }, 2: { v: 52, t: 2, s: 'm' } },
    },
    mergeData: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 2 }],
    freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } },
};
await S.loadSnapshot(snapDef, '带标题.xlsx', null);
await sleep(900);
"""

# 同样的数据去掉标题行（表头在第 1 行）——回归对照
PLAIN_SNAP = r"""
const snapDef = {
  id: 't2', name: '无标题', sheetOrder: ['s1'],
  styles: { h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } }, m: { n: { pattern: '#,##0' } } },
  sheets: { s1: { id: 's1', name: '销售', rowCount: 200, columnCount: 12,
    cellData: {
      0: { 0: { v: '月份', t: 1, s: 'h' }, 1: { v: '销售额', t: 1, s: 'h' }, 2: { v: '利润', t: 1, s: 'h' } },
      1: { 0: { v: '1月', t: 1 }, 1: { v: 120, t: 2, s: 'm' }, 2: { v: 30, t: 2, s: 'm' } },
      2: { 0: { v: '2月', t: 1 }, 1: { v: 200, t: 2, s: 'm' }, 2: { v: 60, t: 2, s: 'm' } },
      3: { 0: { v: '3月', t: 1 }, 1: { v: 150, t: 2, s: 'm' }, 2: { v: 45, t: 2, s: 'm' } },
      4: { 0: { v: '4月', t: 1 }, 1: { v: 180, t: 2, s: 'm' }, 2: { v: 52, t: 2, s: 'm' } },
    },
    freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } },
};
await S.loadSnapshot(snapDef, '无标题.xlsx', null);
await sleep(900);
"""

# 日期格式列 + 销售额：日期列默认当分类（上一轮刚修的行为，不能弄坏）
DATE_SNAP = r"""
const snapDef = {
  id: 't3', name: '日期列', sheetOrder: ['s1'],
  styles: { h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } }, d: { n: { pattern: 'yyyy-mm-dd' } }, m: { n: { pattern: '#,##0' } } },
  sheets: { s1: { id: 's1', name: '销售', rowCount: 200, columnCount: 12,
    cellData: {
      0: { 0: { v: '日期', t: 1, s: 'h' }, 1: { v: '销售额', t: 1, s: 'h' } },
      1: { 0: { v: 45293, t: 2, s: 'd' }, 1: { v: 1000, t: 2, s: 'm' } },
      2: { 0: { v: 45294, t: 2, s: 'd' }, 1: { v: 2000, t: 2, s: 'm' } },
      3: { 0: { v: 45295, t: 2, s: 'd' }, 1: { v: 3000, t: 2, s: 'm' } },
    },
    freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } },
};
await S.loadSnapshot(snapDef, '日期列.xlsx', null);
await sleep(900);
"""

# 组合图数据：柱（销售额）+ 线（利润）数值完全相同 → 数据标签精确重叠（最常见的情况）
COMBO_SNAP = r"""
const mon = ['1月', '2月', '3月', '4月', '5月', '6月'];
const bar = [120, 200, 150, 180, 220, 170];
const rows = { 0: { 0: { v: '月份', t: 1, s: 'h' }, 1: { v: '销售额', t: 1, s: 'h' }, 2: { v: '利润', t: 1, s: 'h' } } };
for (let i = 0; i < 6; i++) rows[i + 1] = { 0: { v: mon[i], t: 1 }, 1: { v: bar[i], t: 2, s: 'm' }, 2: { v: bar[i], t: 2, s: 'm' } };
const snapDef = {
  id: 't4', name: '组合图', sheetOrder: ['s1'],
  styles: { h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } }, m: { n: { pattern: '#,##0' } } },
  sheets: { s1: { id: 's1', name: '销售', rowCount: 200, columnCount: 12, cellData: rows,
    freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } },
};
await S.loadSnapshot(snapDef, '组合图.xlsx', null);
await sleep(900);
"""

# 读快照里最后一张新建图表的关键模型数据（不依赖界面）
READ_MODEL = r"""
const snap = await S.getSnapshot();
const list = (snap.__charts ?? []).filter(c => c.source === 'created');
const m = list[list.length - 1];
return m ? {
  title: m.title, kind: m.kind,
  seriesNames: (m.series ?? []).map(s => s.name),
  seriesTypes: (m.series ?? []).map(s => s.type),
  categories: m.series?.[0]?.categories ?? null,
  firstValues: (m.series ?? []).map(s => (s.values ?? []).slice(0, 4)),
  range: m.range ? { headerRow: m.range.headerRow, dataStartRow: m.range.dataStartRow, categoriesCol: m.range.categoriesCol, valueCols: m.range.valueCols } : null,
} : null;
"""


@probe("titled_bar_model")
def _():
    return TITLED_SNAP + r"""
await S.runTask('chart-create', { range: 'A1:C6', kind: 'bar' });
await sleep(700);
""" + READ_MODEL


@probe("plain_bar_model")
def _():
    return PLAIN_SNAP + r"""
await S.runTask('chart-create', { range: 'A1:C5', kind: 'bar' });
await sleep(700);
""" + READ_MODEL


@probe("date_col_model")
def _():
    return DATE_SNAP + r"""
await S.runTask('chart-create', { range: 'A1:B4', kind: 'bar' });
await sleep(700);
""" + READ_MODEL


@probe("summary_fields")
def _():
    return TITLED_SNAP + r"""
const sh = api.getActiveWorkbook().getActiveSheet();
sh.setActiveRange(sh.getRange(0, 0, 6, 3));
await sleep(400);
[...document.querySelectorAll('button')].find(b => (b.title || '').startsWith('汇总表'))?.click();
await sleep(900);
const chips = [...document.querySelectorAll('.summary-modal .field-chip-btn')].map(b => ({ text: b.textContent.trim(), title: b.title }));
const hookHeaders = window.__SHEETPI_CHART__?.summaryFields?.()?.headers ?? null;
document.querySelector('.summary-modal')?.closest('.modal-mask')?.click();
await sleep(400);
return { chips, hookHeaders };
"""


@probe("summary_type_flags")
def _():
    # 标题行也要从「第一行像不像表头」警告和字段类型徽标的判断里跳过（和 summaryFields 同一套判定）。
    # A：标题行 + 真表头 + 仅 1 行数据 → 数值列徽标应是 num（不跳标题行的话表头行掺进统计，比例掉到 50% 变 txt），且无“第一行不是表头”警告。
    # B：标题行 + 下面全是数字行（没有文字表头）→ 表头候选行像数据，应出现“第一行看起来不是表头”警告。
    return r"""
const mkSnap = (id, name, body) => {
  const rows = { 0: { 0: { v: '2024 年销售汇总', t: 1, s: 'h' } } };
  body.forEach((r, i) => { rows[i + 1] = { 0: { v: r[0], t: typeof r[0] === 'number' ? 2 : 1 }, 1: { v: r[1], t: typeof r[1] === 'number' ? 2 : 1 }, 2: { v: r[2], t: typeof r[2] === 'number' ? 2 : 1 } } });
  return {
    id, name, sheetOrder: ['s1'],
    styles: { h: { bl: 1, bg: { rgb: '#1f2937' }, cl: { rgb: '#ffffff' } }, m: { n: { pattern: '#,##0' } } },
    sheets: { s1: { id: 's1', name: '销售', rowCount: 200, columnCount: 12, cellData: rows,
      mergeData: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 2 }],
      freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } },
  };
};
const openReadClose = async () => {
  [...document.querySelectorAll('button')].find(b => (b.title || '').startsWith('汇总表'))?.click();
  await sleep(900);
  const chips = [...document.querySelectorAll('.summary-modal .field-chip-btn')].map(b => ({ text: b.textContent.trim(), num: b.classList.contains('num') }));
  const firstRowWarning = [...document.querySelectorAll('.summary-modal .summary-count-warning')].some(el => (el.textContent || '').includes('第一行看起来不是表头'));
  document.querySelector('.summary-modal')?.closest('.modal-mask')?.click();
  await sleep(400);
  return { chips, numCount: chips.filter(c => c.num).length, firstRowWarning };
};
// A：标题 + 文字表头 + 1 行数据（只有跳过标题行，数值列的数值占比才是 100% → 徽标 num）
await S.loadSnapshot(mkSnap('fa', '徽标A.xlsx', [['月份', '销售额', '利润'], ['1月', 120, 30]]), '徽标A.xlsx', null);
await sleep(900);
let shA = api.getActiveWorkbook().getActiveSheet();
shA.setActiveRange(shA.getRange(0, 0, 3, 3));
await sleep(400);
const caseA = await openReadClose();
// B：标题 + 全数字行（没有文字表头）→ 表头候选行像数据，应出现「第一行看起来不是表头」警告
await S.loadSnapshot(mkSnap('fb', '徽标B.xlsx', [[100, 200, 300], [110, 210, 310]]), '徽标B.xlsx', null);
await sleep(900);
let shB = api.getActiveWorkbook().getActiveSheet();
shB.setActiveRange(shB.getRange(0, 0, 3, 3));
await sleep(400);
const caseB = await openReadClose();
return {
  caseA_textHeader: { chips: caseA.chips, numCount: caseA.numCount, firstRowWarning: caseA.firstRowWarning },
  caseB_numericHeaderRow: { chips: caseB.chips, numCount: caseB.numCount, firstRowWarning: caseB.firstRowWarning },
};
"""


@probe("shot_titled_default")
def _(send, ev):
    ev(js(TITLED_SNAP + r"""
await S.runTask('chart-create', { range: 'A1:C6', kind: 'bar' });
await sleep(1000);
return true;
"""))
    return {"shot": save_shot(send, "titled-default")}


@probe("shot_combo_labels")
def _(send, ev):
    ev(js(COMBO_SNAP + r"""
await S.runTask('chart-create', { range: 'A1:C7', kind: 'combo', dataLabels: true });
await sleep(1000);
return true;
"""))
    return {"shot": save_shot(send, "combo-labels")}


if __name__ == "__main__":
    run(PROBES)
