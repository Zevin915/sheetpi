// 工作表面板纯函数回归：重命名校验、副本名生成、上移/下移的顺序计算
//
// 面板的重命名入口（src/App.tsx sheetMgr().run("rename")）与 AI 的 sheet_op.rename 共用
// validateSheetName。本文件持有一份镜像实现 + 用例，并用引擎同源规则核对：
//   - 非空、≤31 字符、不含 [ ] : * ? / \（对应 @univerjs/core nameCharacterCheck 的主要规则；
//     引擎 UI 版还拒绝首尾单引号，应用侧（含 AI 路径）沿用更宽松的 validateSheetName，见汇报）
//   - 重名判断大小写不敏感（对应 workbook.checkSheetName）
// 注意：镜像实现要与 src/appHelpers.ts 的 validateSheetName 保持同步（两处都有注释互相指向）。
// 运行：pnpm tsx scripts/test-sheets-panel.ts
//
// move/to 的期望结果按引擎 SetWorksheetOrderMutation 的语义模拟：
//   sheetOrder.splice(from, 1); sheetOrder.splice(to, 0, id)  （见 @univerjs/sheets set-worksheet-order.mutation.ts）

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}

/* ---- 镜像实现（与 src/appHelpers.ts 的 validateSheetName 保持一致；trim 也在内） ---- */
const SHEET_NAME_MAX = 31;
function validateSheetName(name: any, existing: string[], self?: string): string {
  const nm = String(name ?? "").trim();
  if (!nm) throw new Error("工作表名不能为空");
  if (nm.length > SHEET_NAME_MAX) throw new Error(`工作表名「${nm}」超过 ${SHEET_NAME_MAX} 个字符（当前 ${nm.length} 个）`);
  const bad = Array.from(new Set(nm.match(/[\[\]:*?/\\]/g) ?? []));
  if (bad.length) throw new Error(`工作表名不能包含这些字符：${bad.join(" ")}（Excel 不允许 [ ] : * ? / \\）`);
  const norm = nm.toLowerCase();
  const dup = existing.find((x) => String(x).toLowerCase() === norm && String(x) !== String(self ?? ""));
  if (dup) throw new Error(`工作表「${dup}」已存在`);
  return nm;
}

/* ---- 引擎同源规则（还原 @univerjs/core nameCharacterCheck：非法返回 false） ---- */
function engineNameCharacterCheck(name: string): boolean {
  if (name.length === 0) return false;
  if (name.length > 31) return false;
  if (name.startsWith("'") || name.endsWith("'")) return false;
  if (/[:\\/\?\*\[\]]/.test(name)) return false;
  return true;
}

/* ---- 引擎同源规则（还原 @univerjs/sheets getCopyUniqueSheetName 的取名逻辑，zh-CN 文案「（副本{0}）」） ---- */
function copyUniqueName(existing: string[], name: string): string {
  const taken = (n: string) => existing.some((x) => x.toLowerCase() === n.toLowerCase()); // checkSheetName 大小写不敏感
  let output = `${name} （副本）`;
  let count = 2;
  while (taken(output)) {
    output = `${name} （副本${count}）`;
    count++;
  }
  return output;
}

/* ---- 引擎同源规则（还原 SetWorksheetOrderMutation：先删后插） ---- */
function applyMove(sheetOrder: string[], fromId: string, toOrder: number): string[] {
  const out = [...sheetOrder];
  const from = out.indexOf(fromId);
  out.splice(from, 1);
  out.splice(toOrder, 0, fromId);
  return out;
}

function main() {
  let threw = 0;
  const tryName = (name: any, existing: string[], self?: string) => {
    try { validateSheetName(name, existing, self); return ""; } catch (e: any) { return String(e.message); }
  };

  // 1. 非法名称：与引擎 nameCharacterCheck 结论一致（除了引擎 UI 版额外限制的首尾单引号，应用侧允许，见文件头说明）
  const corpus: [string, string][] = [
    ["", "空名称"],
    ["销售", "普通中文"],
    ["a".repeat(31), "31 字符上限"],
    ["a".repeat(32), "32 字符超限"],
    ["含:冒号", "冒号"],
    ["含\\反斜杠", "反斜杠"],
    ["含/斜杠", "斜杠"],
    ["含?问号", "问号"],
    ["含*星号", "星号"],
    ["含[方括", "左方括号"],
    ["含]方括", "右方括号"],
  ];
  for (const [name, label] of corpus) {
    const mine = tryName(name, []);
    const engineOk = engineNameCharacterCheck(name);
    const expectErr = !engineOk;
    assert(!!mine === expectErr, `与引擎规则一致：${label} → ${mine || "合法"}`);
  }
  assert(tryName("'开头", []) === "" && tryName("结尾'", []) === "", "首尾单引号应用侧允许（与引擎 UI 版的差异，见文件头）");
  assert(tryName("中间'引号", []) === "", "中间单引号允许");
  assert(tryName("   ", []) !== "", "纯空格 trim 后为空被拒绝（引擎 UI 版 rename 同样先 trim 再判空）");

  // 2. 重名：大小写不敏感（与 workbook.checkSheetName 一致）；self 排除本表
  assert(tryName("Sales", ["销售", "sales"]) !== "", "重名（大小写不同）被拒绝");
  assert(tryName("sales ", ["sales"]) !== "", "入口 trim 后撞已有名被拒绝");
  assert(tryName("sales", ["sales"], "sales") === "", "本表自己不算重名（self 排除）");
  assert(tryName("SALES", ["sales"], "sales") === "", "只改大小写允许（排除的是本表旧名）");
  assert(tryName("销售2", ["销售", "sales"]) === "", "不同名允许");

  // 3. trim：前后空格去掉后返回
  assert(validateSheetName("  销售  ", []) === "销售", "返回值已 trim");

  // 4. 副本名生成：与引擎 getCopyUniqueSheetName 输出一致
  assert(copyUniqueName(["销售"], "销售") === "销售 （副本）", "首个副本名「销售 （副本）」");
  assert(copyUniqueName(["销售", "销售 （副本）"], "销售") === "销售 （副本2）", "第二个副本名「销售 （副本2）」");
  assert(copyUniqueName(["销售", "销售 （副本）", "销售 （副本2）"], "销售") === "销售 （副本3）", "第三个副本名「销售 （副本3）」");
  assert(copyUniqueName(["data"], "data") === "data （副本）", "英文名副本");

  // 5. 上移/下移：按引擎 mutation 语义算新顺序
  const order = ["一", "二", "三", "四"];
  assert(JSON.stringify(applyMove(order, "二", 0)) === JSON.stringify(["二", "一", "三", "四"]), "「二」上移到最前");
  assert(JSON.stringify(applyMove(order, "三", 3)) === JSON.stringify(["一", "二", "四", "三"]), "「三」下移到最后");
  assert(JSON.stringify(applyMove(order, "二", 2)) === JSON.stringify(["一", "三", "二", "四"]), "「二」下移一位=与「三」交换");
  assert(JSON.stringify(applyMove(order, "三", 1)) === JSON.stringify(["一", "三", "二", "四"]), "「三」上移一位=与「二」交换");
  // 含隐藏表：顺序仍按完整 sheetOrder 计算（隐藏表占位）
  const withHidden = ["一", "隐", "三"];
  assert(JSON.stringify(applyMove(withHidden, "三", 1)) === JSON.stringify(["一", "三", "隐"]), "隐藏表占位：上移/下移按相邻位交换");
  assert(applyMove(order, "一", -1).length === 4, "越界负索引不丢表（App 侧会先行拦截）");
  void threw;

  // 6. 结果
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail > 0) process.exit(1);
}

main();
