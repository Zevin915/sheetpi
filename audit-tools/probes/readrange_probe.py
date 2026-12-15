#!/usr/bin/env python3
"""QA 2026-12-15 · read-range 大区域截断 + 文本转数值批量通道 探针。

背景（主人真实使用反馈）：4000+ 行大表上助手用 task(read-range) 读全区域，只拿到
truncateToolResult 的 84KB 级「截断预览」——半截 JSON、没有行级续读信息，被迫退化成
sql-query 每 200 行一批逐块搬值。本探针两条线：

  diag    只记录不判：getValues/getCellDatas/getDisplayValues 在格式化数字格上的实际形状、
          read_range 超限报错、大结果过 truncateToolResult 后的形态、text2num 混合列行为。
  regress 修复后的回归断言：
          R1  read_range 超过旧 5000 格上限的区域不再硬报错，返回结构化截断
              （truncated/totalRows/shownRows/nextStartRow/nextRange），JSON 完整可解析、
              长度在写回历史预算内；
          R2  按 nextRange 续读能拼回完整数据（分块循环 stitched 全等于原数据）；
          R3  小区域读取行为不变（无 truncated 字段、hiddenRows/note 语义同旧）；
          R4  truncateToolResult 对 values 键做行级裁剪（truncated/total/shown，
              display/formulas 同步裁齐），不再返回半截 JSON 预览；
          R5  文本转数值混合列（真文本/文本型数字/真数字/空格/千分位/货币/百分号/编号）
              转换后 SUM/COUNT 正确，编号类（长数字/前导零）保留文本，公式格不被覆盖。

运行：/usr/bin/python3 audit-tools/probes/readrange_probe.py regress   （或 diag / 全部）
前置：dev server 已运行（SHEETPI_URL，默认 5188）。静音由 harness 保证。
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, run, js, PROBES  # noqa: E402


def cell_rows_js():
    """JS 侧的 4000 行单列数据构造器（在浏览器里跑，返回 cellData 字典）。"""
    return r'''
    const cellRows = (n) => {
      const rows = { 0: { 0: { v: "数值", t: 1 } } };
      for (let i = 1; i <= n; i++) {
        if (i % 97 === 0) rows[i] = { 0: { v: null } };
        else if (i % 53 === 0) rows[i] = { 0: { v: "备注" + i, t: 1 } };
        else rows[i] = { 0: { v: Math.round((4500 + i * 1.37) * 100) / 100, t: 2 } };
      }
      return rows;
    };
    '''


@probe("diag")
def _():
    return cell_rows_js() + r'''
    const out = {};
    // 1) 三种读法在格式化数字格上的实际形状（numfmt 拦截器是否动过 getValues）
    {
      const sh = await load({
        0: { 0: { v: "数值", t: 1 }, 1: { v: "文本", t: 1 } },
        1: { 0: { v: 4567.89, t: 2 }, 1: { v: "4567.89", t: 1 } },
        2: { 0: { v: 0.12, t: 2, s: "0%" }, 1: { v: "文本格", t: 1 } },
        3: { 0: { v: 1234567.5, t: 2, s: "#,##0.00" }, 1: { v: null } },
      }, "diag-shape", { rows: 100, cols: 4 });
      const rng = sh.getRange(1, 0, 3, 1);
      out.getValues = rng.getValues();
      out.getDisplayValues = rng.getDisplayValues();
      out.getCellDatas = rng.getCellDatas();
      sh.setActiveRange(sh.getRange(0, 0, 4, 2));
    }
    // 2) read_range 大区域（>旧 5000 格上限）行为；先选区（隐私守卫要求读取范围落在选区内）
    await load(cellRows(4200), "diag-big", { rows: 4500, cols: 8 });
    try {
      const sh2 = api.getActiveWorkbook().getActiveSheet();
      sh2.setActiveRange(sh2.getRange(0, 0, 4200, 3));
      const r = await S.agentRun("read_range", { range: "A1:C4200" });
      out.big = { ok: true, keys: Object.keys(r), note: String(r.error ?? r.note ?? "") };
    } catch (e) { out.big = { ok: false, error: String(e && e.message || e) }; }
    // 3) 单列 4000 行（≤旧上限）：结果大小 + 过 truncateToolResult 后的形态
    try {
      const sh3 = api.getActiveWorkbook().getActiveSheet();
      sh3.setActiveRange(sh3.getRange(0, 0, 4000, 1));
      const r = await S.agentRun("read_range", { range: "A1:A4000" });
      const raw = JSON.stringify(r);
      const tasks = await import("/src/tasks.ts");
      const t = tasks.truncateToolResult(raw);
      let parsed = null; try { parsed = JSON.parse(t); } catch {}
      out.single = {
        rawChars: raw.length,
        truncChars: t.length,
        keys: parsed ? Object.keys(parsed) : null,
        truncated: parsed && parsed.truncated,
        totalLength: parsed && parsed.totalLength,
        previewTail: parsed && typeof parsed.preview === "string" ? parsed.preview.slice(-80) : null,
      };
    } catch (e) { out.single = { error: String(e && e.message || e) }; }
    return out;
    '''


@probe("regress")
def _():
    return r'''
    const out = { R1: null, R2: null, R3: null, R4: null, R5: null };
    const tasks = await import("/src/tasks.ts");

    // ---------- R1/R2：4200 行 × 3 列（12600 格，超过旧 5000 上限） ----------
    {
      // A 列数值、B 列文本型数字、C 列混合；首行表头
      const cells = {};
      cells[0] = { 0: { v: "数值", t: 1 }, 1: { v: "文本数字", t: 1 }, 2: { v: "混合", t: 1 } };
      const truth = [];
      for (let i = 1; i <= 4200; i++) {
        const a = round2(100 + i * 0.5);
        const b = String(round2(200 + i * 0.25));
        const c = i % 100 === 0 ? null : (i % 7 === 0 ? `文本${i}` : a);
        cells[i] = { 0: { v: a, t: 2 }, 1: { v: b, t: 1 }, ...(c === null ? {} : { 2: typeof c === "string" ? { v: c, t: 1 } : { v: c, t: 2 } }) };
        truth.push([a, b, c]);
      }
      // 读的是 A1:C4201（含表头行），真值也要带表头
      truth.unshift(["数值", "文本数字", "混合"]);
      function round2(x) { return Math.round(x * 100) / 100; }
      await load(cells, "rr-big", { rows: 4500, cols: 8 });
      const shBig = api.getActiveWorkbook().getActiveSheet();
      shBig.setActiveRange(shBig.getRange(0, 0, 4201, 3));
      let r;
      try { r = await S.agentRun("read_range", { range: "A1:C4201" }); }
      catch (e) { out.R1 = { fail: "agentRun threw: " + String(e && e.message || e) }; }

      if (!out.R1) {
        const raw = JSON.stringify(r);
        const parsed = JSON.parse(raw);   // 必须是完整可解析 JSON
        out.R1 = {
          rawChars: raw.length,
          parseable: true,
          truncated: parsed.truncated === true,
          totalRows: parsed.totalRows,
          shownRows: parsed.shownRows,
          nextStartRow: parsed.nextStartRow,
          nextRange: parsed.nextRange,
          valuesRows: Array.isArray(parsed.values) ? parsed.values.length : null,
          withinHistoryBudget: raw.length <= 8000,
        };
        // R2：按 nextRange 循环续读，拼回全量并与真值比对
        const stitched = [...(parsed.values || [])];
        let guard = 0;
        let cur = parsed;
        while (cur && cur.truncated && cur.nextRange && guard++ < 200) {
          const nxt = await S.agentRun("read_range", { range: cur.nextRange });
          const p2 = JSON.parse(JSON.stringify(nxt));
          stitched.push(...(p2.values || []));
          cur = p2;
        }
        let same = stitched.length === truth.length;
        if (same) {
          for (let i = 0; i < truth.length; i++) {
            for (let c = 0; c < 3; c++) {
              const got = stitched[i][c], want = truth[i][c];
              const eq = want === null ? (got === null || got === undefined) : String(got) === String(want);
              if (!eq) { same = false; out.R2 = { fail: `行 ${i + 1} 列 ${c}: got=${JSON.stringify(got)} want=${JSON.stringify(want)}` }; break; }
            }
            if (!same) break;
          }
        } else {
          out.R2 = { fail: `行数不齐 stitched=${stitched.length} truth=${truth.length}` };
        }
        if (same) out.R2 = { ok: true, chunks: guard, stitchedRows: stitched.length };
      }

      // ---------- R3：小区域行为不变 ----------
      try {
        shBig.setActiveRange(shBig.getRange(0, 0, 3, 2));
        const r3 = await S.agentRun("read_range", { range: "A1:B3" });
        const p3 = JSON.parse(JSON.stringify(r3));
        out.R3 = {
          keys: Object.keys(p3).sort(),
          noTruncated: p3.truncated === undefined,
          valuesRows: Array.isArray(p3.values) ? p3.values.length : null,
          range: p3.range, sheet: p3.sheet,
        };
      } catch (e) { out.R3 = { fail: String(e && e.message || e) }; }
    }

    // ---------- R4：truncateToolResult 对 values 键的行级裁剪 ----------
    {
      const big = { values: [], display: [], formulas: [], sheet: "S", range: "A1:A4000" };
      for (let i = 0; i < 4000; i++) { big.values.push([i]); big.display.push([String(i)]); big.formulas.push([null]); }
      const t = tasks.truncateToolResult(JSON.stringify(big));
      let p = null; try { p = JSON.parse(t); } catch {}
      out.R4 = {
        parseable: !!p,
        keys: p ? Object.keys(p).sort() : null,
        truncated: p && p.truncated, total: p && p.total, shown: p && p.shown,
        valuesRows: p && Array.isArray(p.values) ? p.values.length : null,
        displayRows: p && Array.isArray(p.display) ? p.display.length : null,
        formulasRows: p && Array.isArray(p.formulas) ? p.formulas.length : null,
        chars: t.length,
        noPreviewField: p ? !("preview" in p) : null,
      };
    }

    // ---------- R5：文本转数值混合列，SUM/COUNT 正确 ----------
    {
      // 一列 12 行混合：表头、真文本、文本型数字、真数字、空格、千分位、货币、百分号、全角、编号(保留)、身份证(保留)、公式格
      const cells = {
        0: { 0: { v: "混合列", t: 1 } },
        1: { 0: { v: "纯文本", t: 1 } },                 // 不转
        2: { 0: { v: "4567.89", t: 1 } },                // → 4567.89
        3: { 0: { v: 42, t: 2 } },                       // 真数字不动
        4: { 0: { v: "  ", t: 1 } },                     // 纯空格不动
        5: { 0: { v: "1,234.56", t: 1 } },               // → 1234.56
        6: { 0: { v: "￥99", t: 1 } },                   // → 99
        7: { 0: { v: "12%", t: 1 } },                    // → 0.12 + 百分号格式
        8: { 0: { v: "１２３４", t: 1 } },               // 全角 → 1234
        9: { 0: { v: "007", t: 1 } },                    // 前导零编号：保留文本
        10: { 0: { v: "110101199001011234", t: 1 } },    // 身份证：保留文本
        11: { 0: { f: "=1+1", v: 2, t: 2 } },            // 公式格：不被覆盖
      };
      const sh = await load(cells, "t2n-mixed", { rows: 100, cols: 4 });
      // 等「表头可读」再动手：重文档后切新文档，快照换元有时慢一拍，过早读回会拿到空矩阵
      let shNow = api.getActiveWorkbook().getActiveSheet();
      for (let i = 0; i < 40; i++) {
        const h = shNow.getRange(0, 0, 1, 1).getCellDatas();
        if (h && h[0] && h[0][0] && (h[0][0].v === "混合列")) break;
        await sleep(250);
        shNow = api.getActiveWorkbook().getActiveSheet();
      }
      const res = await S.agentRun("data_op", { action: "text2num", range: "A1:A12" });
      await sleep(600);
      shNow = api.getActiveWorkbook().getActiveSheet();
      const after = shNow.getRange(0, 0, 12, 1).getCellDatas();
      // 读回优先走助手通道（read-range 任务）——这就是修复后的读取路径本身；getCellDatas 只作对照
      shNow.setActiveRange(shNow.getRange(0, 0, 12, 1));
      const rr = JSON.parse(JSON.stringify(await S.agentRun("read_range", { range: "A1:A12" })));
      const vals = Array.isArray(rr.values) && rr.values.length === 12
        ? rr.values.map((row) => (row && row[0] !== undefined) ? row[0] : null)
        : after.map((c) => (c && typeof c === "object") ? (c.v === undefined ? null : c.v) : c);
      const fmt0 = after[7] && after[7].s;
      // SUM/COUNT：排除表头(第0行)后 2..11 行应是 4567.89+42+1234.56+99+0.12+1234+2 = 7179.57
      const wantSum = round2(4567.89 + 42 + 1234.56 + 99 + 0.12 + 1234 + 2);
      function round2(x) { return Math.round(x * 100) / 100; }
      let sum = 0, count = 0;
      for (let i = 1; i < 12; i++) {
        if (typeof vals[i] === "number") { sum += vals[i]; count++; }
      }
      sum = round2(sum);
      // 引擎级 SUM：临时写公式核对
      const ev = await S.runTask("formula-evaluate", { formula: "=SUM(A2:A12)" }).catch((e) => ({ error: String(e && e.message || e) }));
      const evSum = typeof ev === "object" ? (ev.result ?? ev.value ?? ev.error) : ev;
      out.R5 = {
        changed: res.changed,
        vals,
        idLikeKept: vals[9] === "007" && vals[10] === "110101199001011234",
        formulaKept: vals[11] === 2,
        percentKept: vals[7] === 0.12,
        percentFmt: fmt0,
        jsSum: sum, jsCount: count,
        wantSum,
        sumOk: sum === wantSum && count === 7,
        engineSum: evSum,
      };
    }

    // ---------- R6：大表批量文本转数值（主人真实场景：4000+ 行列级换算） ----------
    {
      // 4000 行文本型数字（含每 50 行一个编号保留、每 40 行一个纯文本）→ 批量转 → 续读拼回 → SUM/COUNT
      const cells = { 0: { 0: { v: "金额", t: 1 } } };
      const wantVals = ["金额"]; // 表头
      let wantSum = 0, wantNums = 0, wantKeptText = 0;
      for (let i = 1; i <= 4000; i++) {
        if (i % 50 === 0) { cells[i] = { 0: { v: "00" + i, t: 1 } }; wantVals.push("00" + i); wantKeptText++; }
        else if (i % 40 === 0) { cells[i] = { 0: { v: "备注" + i, t: 1 } }; wantVals.push("备注" + i); wantKeptText++; }
        else { const v = Math.round((500 + i * 0.13) * 100) / 100; cells[i] = { 0: { v: String(v), t: 1 } }; wantVals.push(v); wantSum += v; wantNums++; }
      }
      wantSum = Math.round(wantSum * 100) / 100;
      await load(cells, "t2n-big", { rows: 4500, cols: 4 });
      let shBig2 = api.getActiveWorkbook().getActiveSheet();
      // 等表头可读（同 R5 的稳定做法）
      for (let i = 0; i < 40; i++) {
        const h = shBig2.getRange(0, 0, 1, 1).getCellDatas();
        if (h && h[0] && h[0][0] && h[0][0].v === "金额") break;
        await sleep(250);
        shBig2 = api.getActiveWorkbook().getActiveSheet();
      }
      const t0 = Date.now();
      const res6 = await S.agentRun("data_op", { action: "text2num", range: "A1:A4001" });
      const convertMs = Date.now() - t0;
      await sleep(600);
      // 续读拼回整列：走修复后的 read_range 通道（分块循环）
      shBig2 = api.getActiveWorkbook().getActiveSheet();
      shBig2.setActiveRange(shBig2.getRange(0, 0, 4001, 1));
      const t1 = Date.now();
      const first = JSON.parse(JSON.stringify(await S.agentRun("read_range", { range: "A1:A4001" })));
      const got = [...(first.values || [])];
      let cur = first, chunks = 1;
      while (cur && cur.truncated && cur.nextRange && chunks < 200) {
        const nxt = JSON.parse(JSON.stringify(await S.agentRun("read_range", { range: cur.nextRange })));
        got.push(...(nxt.values || []));
        cur = nxt; chunks++;
      }
      const readMs = Date.now() - t1;
      const gotVals = got.map((row) => (row && row[0] !== undefined) ? row[0] : null);
      let sum = 0, nums = 0, keptText = 0, mismatches = 0;
      for (let i = 0; i < wantVals.length; i++) {
        const g = gotVals[i], w = wantVals[i];
        if (typeof g === "number") { sum += g; nums++; }
        else keptText++;
        const eq = w === null ? (g === null || g === undefined) : String(g) === String(w);
        if (!eq && mismatches < 3) mismatches++;  // 记前几个不匹配
      }
      sum = Math.round(sum * 100) / 100;
      const ev6 = await S.runTask("formula-evaluate", { formula: "=SUM(A2:A4001)" }).catch((e) => ({ error: String(e && e.message || e) }));
      const evSum6 = typeof ev6 === "object" ? (ev6.result ?? ev6.value ?? ev6.error) : ev6;
      out.R6 = {
        changed: res6.changed,
        convertMs, readMs, chunks,
        rows: gotVals.length,
        nums, keptText,
        wantNums, wantKeptText, wantSum,
        sum, mismatches,
        sumOk: sum === wantSum && nums === wantNums,
        countOk: nums === wantNums && keptText === wantKeptText + 1, // +1 是表头
        stitchOk: mismatches === 0 && gotVals.length === wantVals.length,
        engineSum: evSum6,
      };
    }
    return out;
    '''


if __name__ == "__main__":
    names = sys.argv[1:] or ["diag", "regress"]
    run({k: v for k, v in PROBES.items() if k in names})
