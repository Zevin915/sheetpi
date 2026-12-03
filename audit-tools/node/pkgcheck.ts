// 生成一个“典型导出文件”供 schema/validate_xlsx.py 做整包架构校验：
// 在应用保存路径得到的快照上再加一张带内部超链接的「目录」表（目录/定义名/批注/超链接/筛选/条件格式/大纲）。
// 前置：先跑 probe_round1.py P2_app_path_snapshot
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/pkgcheck.ts
// 之后：python3 audit-tools/schema/validate_xlsx.py audit-tools/.work/pkg/Typical.xlsx
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotToXlsx } from "../../src/convert";
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".work");
const SRC = path.join(WORK, "out", "probe_round1", "P2_app_path_snapshot.appSnap.json");
(async () => {
  if (!existsSync(SRC)) throw new Error(`缺少 ${SRC}，先运行 probe_round1.py P2_app_path_snapshot`);
  const snap = JSON.parse(readFileSync(SRC, "utf-8"));
  snap.sheets.toc = { id: "toc", name: "目录", rowCount: 200, columnCount: 26, mergeData: [], freeze: { xSplit: 0, ySplit: 1, startRow: 1, startColumn: 0 },
    cellData: { 0: { 0: { v: "序号", t: 1 }, 1: { v: "工作表", t: 1 }, 2: { v: "链接", t: 1 } },
      1: { 0: { v: 1, t: 2 }, 1: { v: "数据", t: 1 }, 2: { v: "打开", t: 1 } }, 2: { 0: { v: 2, t: 2 }, 1: { v: "第二表", t: 1 }, 2: { v: "打开", t: 1 } } } };
  snap.sheetOrder = ["toc", ...snap.sheetOrder.filter((x: string) => x !== "toc")];
  snap.__toc = { sheetId: "toc", rows: { 1: "sheet1", 2: "sheet2" } };
  mkdirSync(path.join(WORK, "pkg"), { recursive: true });
  const out = path.join(WORK, "pkg", "Typical.xlsx");
  writeFileSync(out, Buffer.from(await snapshotToXlsx(snap)));
  console.log("已生成", out);
})();
