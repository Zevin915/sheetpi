// 日常小功能回归：按工作表导出 CSV、Σ 自动求和的目标推断、撤销/重做与行高列宽入口的接线约束
//
// 说明：撤销/重做、底栏 Σ、行高/列宽对话框的交互都在浏览器探针（audit-tools/probes/daily_probe.py）里验证；
//      这里覆盖可离线跑的纯逻辑（src/files.ts 新增部分）+ 用源码断言把关 App.tsx 的关键接线（与
//      test-regress-assistant.ts 同一做法，App.tsx 依赖 Univer DOM 无法在 Node 里直接 import）。
// 运行：pnpm exec tsx scripts/test-daily.ts
import { readFileSync } from "node:fs";
import { numberFormatToDisplay, sheetToCsv, snapshotToCsv, autoSumTargets } from "../src/files";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

/* ---------- sheetToCsv：按工作表导出 ---------- */

function testSheetToCsv() {
  const multi = {
    id: "wb", name: "wb", sheetOrder: ["s1", "s2"],
    sheets: [
      {
        id: "s1", name: "明细", cellData: {
          0: { 0: { v: "品名" }, 1: { v: "折扣" }, 2: { v: "日期" } },
          1: { 0: { v: 'a,"b"' }, 1: { v: 0.125, s: { n: { pattern: "0.00%" } } }, 2: { v: 45657, s: { n: { pattern: "yyyy-mm-dd" } } } },
          2: { 0: { v: "line1\nline2" }, 1: { v: 0.5, s: { n: { pattern: "0.00%" } } }, 2: { v: 45658, s: { n: { pattern: "yyyy-mm-dd" } } } },
        },
      },
      { id: "s2", name: "汇总", cellData: { 0: { 0: { v: "另一张表" } } } },
    ],
    styles: {},
  };

  // 显示值：百分比 12.50%、日期 2024-12-31（与 snapshotToCsv 的显示值逻辑一致）
  assert(numberFormatToDisplay(0.125, "0.00%") === "12.50%", "前置：百分比显示值");
  assert(numberFormatToDisplay(45657, "yyyy-mm-dd") === "2024-12-31", "前置：日期显示值");

  const csv = sheetToCsv(multi, "明细");
  assert(csv.startsWith("\uFEFF"), "导出 CSV 带 UTF-8 BOM");
  assert(csv.includes("品名,折扣,日期"), "导出 CSV 指定表含表头行");
  assert(csv.includes("12.50%"), "导出 CSV 百分比写显示值而非 0.125");
  assert(csv.includes("2024-12-31"), "导出 CSV 日期写显示值而非序列号");
  assert(csv.includes('"a,""b"""'), "导出 CSV 转义引号");
  assert(csv.includes('"line1\nline2"'), "导出 CSV 转义换行");
  assert(csv.includes("\r\n"), "导出 CSV 行分隔用 CRLF");

  // 只取指定表：另一张表的数据绝不混入
  assert(!csv.includes("另一张表"), "导出 CSV 不含其他工作表内容");
  const csv2 = sheetToCsv(multi, "汇总");
  assert(csv2.includes("另一张表") && !csv2.includes("品名"), "导出 CSV 可指定第二张表");

  // 省略表名 → 第一张（sheetOrder 顺序）
  assert(sheetToCsv(multi).includes("品名"), "导出 CSV 省略表名时取第一张表");

  // 单表快照也走这条路径
  assert(sheetToCsv({ sheets: [{ id: "s", name: "S", cellData: { 0: { 0: { v: 5 } } } }] }) === "\uFEFF5", "导出 CSV 单表快照可用");

  // 找不到表要抛错，不能静默导出别的表
  let threw = false;
  try { sheetToCsv(multi, "不存在"); } catch { threw = true; }
  assert(threw, "导出 CSV 表名不存在时抛错");

  // 既有行为不回归：snapshotToCsv 多表仍然拒绝
  let rejected = false;
  try { snapshotToCsv(multi); } catch { rejected = true; }
  assert(rejected, "snapshotToCsv 多表仍然直接抛错（既有行为）");

  // 空工作簿
  let empty = false;
  try { sheetToCsv({ sheets: [] }); } catch { empty = true; }
  assert(empty, "导出 CSV 空工作簿抛错");
}

/* ---------- autoSumTargets：Σ 写入位置推断 ---------- */

function noOccupied() { return false; }

function testAutoSumTargets() {
  // 单列多行选区 → 选区下方，公式为该列区域
  const col = autoSumTargets({ startRow: 1, endRow: 5, startColumn: 0, endColumn: 0 }, noOccupied);
  assert(!!col && col.length === 1, "Σ 单列：写 1 个公式");
  assert(col?.[0].row === 6 && col?.[0].col === 0, "Σ 单列：目标在选区下方一格");
  assert(col?.[0].formula === "=SUM(A2:A6)", "Σ 单列：公式 =SUM(A2:A6)");

  // 单行多列选区 → 右侧，公式为整行区域
  const row = autoSumTargets({ startRow: 2, endRow: 2, startColumn: 0, endColumn: 3 }, noOccupied);
  assert(!!row && row.length === 1 && row[0].row === 2 && row[0].col === 4, "Σ 单行多列：目标在右侧一格");
  assert(row?.[0].formula === "=SUM(A3:D3)", "Σ 单行多列：公式 =SUM(A3:D3)");

  // 多行多列选区 → 每列下方各一个
  const grid = autoSumTargets({ startRow: 0, endRow: 2, startColumn: 0, endColumn: 2 }, noOccupied);
  assert(!!grid && grid.length === 3, "Σ 多行多列：每列各 1 个");
  assert(grid?.map((t) => t.col).join(",") === "0,1,2", "Σ 多行多列：列位对齐");
  assert(grid?.every((t) => t.row === 3), "Σ 多行多列：都在选区下一行");
  assert(grid?.[1].formula === "=SUM(B1:B3)", "Σ 多行多列：第二列公式 =SUM(B1:B3)");

  // 多行选区下方被占用 → 改放右侧（每行一个，行内求和）
  const occupiedBelow = (_r: number, c: number) => c <= 2;
  const toRight = autoSumTargets({ startRow: 0, endRow: 1, startColumn: 0, endColumn: 2 }, occupiedBelow);
  assert(!!toRight && toRight.length === 2 && toRight.every((t) => t.col === 3), "Σ 下方占用：改放右侧每行一个");
  assert(toRight?.[0].formula === "=SUM(A1:C1)" && toRight?.[1].formula === "=SUM(A2:C2)", "Σ 下方占用：右侧公式按行求和");

  // 单列选区下方被占用 → 在最后一行右侧放一个整列合计（不覆盖）
  const step = autoSumTargets({ startRow: 0, endRow: 4, startColumn: 2, endColumn: 2 }, (r) => r === 5);
  assert(!!step && step.length === 1 && step[0].row === 4 && step[0].col === 3, "Σ 单列下方占用：右侧一格");
  assert(step?.[0].formula === "=SUM(C1:C5)", "Σ 单列下方占用：右侧写整列合计");

  // 多行多列选区：紧邻下方任一格被占用 → 整体改放右侧（每行一个），与 Excel 习惯一致
  const allRight = autoSumTargets({ startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 }, (_r, c) => c === 1);
  assert(!!allRight && allRight.length === 2 && allRight.every((t) => t.col === 2), "Σ 下方被占用：整体改放右侧");
  assert(allRight?.[0].formula === "=SUM(A1:B1)" && allRight?.[1].formula === "=SUM(A2:B2)", "Σ 右侧公式按行求和");

  // 两侧都放不下 → null（调用方提示，绝不覆盖）
  const all = autoSumTargets({ startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 }, () => true);
  assert(all === null, "Σ 两侧都占用：返回 null");

  // 超过 26 列的列字母（AA）
  const wide = autoSumTargets({ startRow: 0, endRow: 0, startColumn: 26, endColumn: 27 }, noOccupied);
  assert(!!wide && wide[0].formula === "=SUM(AA1:AB1)", "Σ 跨 AA 列：公式列字母正确");

  // 单格选区 → 先下方（=SUM(A1:A1)），下方占用则右侧
  const one = autoSumTargets({ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, noOccupied);
  assert(!!one && one[0].row === 1 && one[0].formula === "=SUM(A1:A1)", "Σ 单格选区：下方写 =SUM(A1:A1)");
  const oneRight = autoSumTargets({ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, (_r, c) => c === 0);
  assert(!!oneRight && oneRight[0].row === 0 && oneRight[0].col === 1, "Σ 单格选区：下方占用时放右侧");
}

/* ---------- App.tsx 接线约束（源码断言，交互行为由浏览器探针把关） ---------- */

function testWiring() {
  const app = src("../src/App.tsx");

  // 撤销/重做按钮必须走 getAPI().undo()/redo()（与 ⌘Z 同一条 Univer UndoCommand 路径），不得另写一套
  assert(/daily-undo[\s\S]{0,200}getAPI\(\)\.undo\(\)/.test(app), "撤销按钮调用 getAPI().undo()（与 ⌘Z 同路径）");
  assert(/daily-redo[\s\S]{0,200}getAPI\(\)\.redo\(\)/.test(app), "重做按钮调用 getAPI().redo()（与 ⌘Z 同路径）");
  assert(/undoRedoStatus\$\.subscribe/.test(app), "撤销/重做按钮状态订阅 undoRedoStatus$（事件驱动，不轮询）");
  assert(/disabled=\{undoRedoCount\.undos <= 0\}/.test(app) && /disabled=\{undoRedoCount\.redos <= 0\}/.test(app), "无可撤销/重做时按钮置灰");

  // 底栏 Σ：按钮挂在 FooterSum（底栏求和胶囊旁），写入包在 runUndoGrouped（进撤销分组）
  assert(/onAutoSum=\{autoSumFromSelection\}/.test(app), "底栏求和胶囊旁挂 Σ 按钮");
  assert(/runUndoGrouped\(\(\) => \{\s*for \(const t of targets\)/.test(app), "Σ 写入包在 runUndoGrouped 里（一步撤销）");

  // 导出 CSV：入口紧挨另存为；导出前先 getSnapshot 取当前内容
  assert(/title="另存为"[^>]*><Icon name="saveAs" \/><\/button>\s*\)\s*&& \(\s*<button className="icon-btn txt-btn" title="导出 CSV（当前工作表）"/s.test(app)
    || (app.indexOf('title="导出 CSV（当前工作表）"') > app.indexOf('title="另存为"') && app.indexOf('title="导出 CSV（当前工作表）"') - app.indexOf('title="另存为"') < 400), "导出 CSV 入口紧挨另存为");
  assert(/const snap = await getSnapshot\(\);[\s\S]{0,300}sheetToCsv\(snap/.test(app), "导出 CSV 前先 getSnapshot 收当前内容");

  // 行高/列宽：复用 resize 任务（runTaskRef → runTask("resize")），不另写实现
  assert(/await runTaskRef\.current\("resize", \{ target, range, size: clamped \}\)/.test(app), "行高/列宽对话框复用 resize 任务实现");
  assert(/title="行高 \/ 列宽：批量设置选中的行或列"/.test(app), "格式栏有行高/列宽入口");

  // 侧栏 agentUndo 的 AI 命令级撤销入口不能被动到
  assert(/onUndo=\{agentUndo\}/.test(app), "侧栏 agentUndo 入口保持不变");
}

async function main() {
  testSheetToCsv();
  testAutoSumTargets();
  testWiring();
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
