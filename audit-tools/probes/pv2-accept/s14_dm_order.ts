/**
 * 复核探针 s14（补修③，纯函数）：「按列口径单解」在拿不到列口径时的表现。
 * 补修③把 compute 的月/日读序交给 columnDateOrder（扫前 40 个标签里 a/b/yyyy 形状里 >12 的那一位），
 * 写出侧才用列格式（dateOrders）。于是「d/m/yyyy 列 + 前 40 行里没有 >12 的日」在应用内刷新这条路上没有口径，
 * 缺省按 m/d 读——读回的 ISO 选中项会对不上行（筛选后无行 / 选中被清洗 / 取到镜像日期）。
 * 期望（独立口径）：d/m/yyyy 列的 05/01/2026 是 1 月 5 日；读回的 ISO 选中项 2026-01-05 应只筛进显示为 05/01/2026 的行。
 *
 * 补修④（2026-12-17）适配（期望逐条未动，见 verify 报告 §15.2）：按终验 §14.6-1，应用内 refresh 这条路
 * 由读源把列口径经 PivotComputeOptions.dateOrders 传进 compute——纯函数探针里没有读源可问，
 * A1 / A2 的场景定义（d/m/yyyy 列）改为显式传 { 0: "dm" }（应用内 readPivotSourceGrid 按列格式
 * 会回报的同一个口径）；A3 / B1 / C1 / A4 不传，分别钉兜底证据 / 整列扫描 / 尾部时刻 / 缺省口径。
 * 用法：node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/s14_dm_order.ts
 */
import { fileURLToPath, pathToFileURL } from "node:url";

type Row = [string, string, number];
let ok = 0;
let bad = 0;
function check(cond: boolean, msg: string): void {
  const cut = msg.indexOf(" —— ");
  const head = cut >= 0 ? msg.slice(0, cut) : msg;
  if (cond) {
    ok++;
    console.log("ok: " + head);
  } else {
    bad++;
    console.log("FAIL: " + msg);
  }
}
const zh = { lang: "zh-CN" as const, blankLabel: "(空白)" };
const base = (n: number) => ({ name: "P", source: { sheet: "明细", ref: `A1:C${n + 1}` }, host: { sheet: "透视表", cell: "A1" }, cols: [] as string[], layout: "compact" as const, rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true });

/** 观察行：只在有这个函数的版本上跑（对照旧分支时不计分） */
function L_obs(cond: boolean, msg: string): void {
  check(cond, msg);
}

async function main(): Promise<void> {
  const root = (process.env.PV_ROOT ?? fileURLToPath(new URL("../../../", import.meta.url))).replace(/\/$/, "");
  const M = await import(pathToFileURL(`${root}/src/pivot/model.ts`).href);
  const C = await import(pathToFileURL(`${root}/src/pivot/compute.ts`).href);
  const { pivotLabelMatchesItem, columnDateOrder } = { ...M, ...C };
  console.log(`被测树：${root}`);

  const totalOf = (rows: Row[], sel: string, field = "日期", dateOrders?: Record<number, string>): { total: unknown; rows: Array<[string, unknown]> } => {
    const spec = { ...base(rows.length), filters: [field], rows: ["区域"], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }], filterSelections: { [field]: sel } };
    const res = C.computePivot(spec, [[field, "区域", "销售额"], ...rows], dateOrders ? { ...zh, dateOrders } : zh);
    return { total: res.grandTotal.values[0], rows: res.rows.map((r: any) => [r.label, r.values[0]]) };
  };
  const Z5 = "【发现 Z5】无证据的 d/m 列在应用内刷新这条路上没有口径";

  /* ---------- A. compute：读回的 ISO 选中项 × d/m 列 ---------- */
  // d/m/yyyy 列：05/01/2026 = 1 月 5 日……（日都在 1..12，列里没有 >12 的位）
  const dmRows: Row[] = [["05/01/2026", "东区", 100], ["05/02/2026", "东区", 200], ["05/03/2026", "西区", 300]];
  let r = totalOf(dmRows, "2026-01-05", "日期", { 0: "dm" });
  check(r.total === 100 && r.rows.length === 1 && r.rows[0][0] === "东区", `A1 d/m 列无证据：读回 ISO 选中项 2026-01-05 应只筛 05/01/2026 那行（东区 100），实际 ${JSON.stringify(r)} —— ${Z5}：缺省按 m/d 读成 5 月 1 日，筛选后无行`);
  if (typeof columnDateOrder === "function") L_obs(columnDateOrder(dmRows.map((x) => x[0])) === undefined, "A1 观察：columnDateOrder 对这列返回 undefined（前 40 个标签里没有 >12 的位）——纯标签给不出口径，这正是 §14.6-1 要读源回报列格式的原因");
  // 同一列再加一行镜像日期 01/05/2026（d/m = 5 月 1 日）
  const dmMirror: Row[] = [...dmRows, ["01/05/2026", "南区", 999]];
  r = totalOf(dmMirror, "2026-01-05", "日期", { 0: "dm" });
  check(r.total === 100 && r.rows.length === 1 && r.rows[0][0] === "东区", `A2 同上 + 镜像行 01/05/2026（d/m = 5 月 1 日，南区 999）：应仍是 东区 100，实际 ${JSON.stringify(r)} —— ${Z5}：取到了镜像日期的行`);
  // 对照：列里出现 >12 的日 → 整列按 d/m 读
  const dmEvidence: Row[] = [...dmMirror, ["13/05/2026", "北区", 40]];
  r = totalOf(dmEvidence, "2026-01-05");
  check(r.total === 100 && r.rows.length === 1, `A3 对照：列里有 13/05/2026 → 全列按 d/m 读，ISO 选中项筛出 东区 100（实际 ${JSON.stringify(r)}）`);
  // 对照：m/d 列（缺省口径就是它）
  r = totalOf([["1/5/2026", "东区", 120], ["5/1/2026", "东区", 200]], "2026-01-05");
  check(r.total === 120, `A4 对照：m/d 列读回 ISO 选中项 2026-01-05 → 东区 120（实际 ${JSON.stringify(r)}）`);

  /* ---------- B. 证据在第 40 行之后 ---------- */
  const late: Row[] = [];
  for (let i = 0; i < 40; i++) late.push(i === 0 ? ["01/05/2026", "南区", 999] : ["05/01/2026", "东区", 1]);
  late.push(["13/05/2026", "北区", 40]); // 第 41 个数据行才有 >12 的日
  r = totalOf(late, "2026-01-05");
  check(r.total === 39 && r.rows.length === 1 && r.rows[0][0] === "东区", `B1 d/m 列的 >12 证据在第 41 个数据行：读回 ISO 选中项应筛出 05/01/2026 的 39 行（东区 39），实际 ${JSON.stringify(r)} —— ${Z5}：只扫前 40 个标签，缺省 m/d 取到了镜像行`);

  /* ---------- C. 日期时间列的口径证据（标签带时刻时正则不认） ---------- */
  const dmDt: Row[] = [["5/1/2026 10:00", "东区", 100], ["13/5/2026 10:00", "西区", 40]];
  r = totalOf(dmDt, "2026-01-05T10:00:00", "日期");
  check(r.total === 100 && r.rows.length === 1 && r.rows[0][0] === "东区", `C1 d/m/yyyy hh:mm 列（标签带时刻，列里有 13）：读回 ISO 选中项 2026-01-05T10:00:00 应筛出 东区 100，实际 ${JSON.stringify(r)} —— ${Z5}：columnDateOrder 的正则要求年份后即结尾，带时刻的标签不提供证据`);

  /* ---------- D. 12 小时制（AM/PM）---------- */
  // 潜伏项：SheetPi 目前把 12 小时制渲染成「上午/下午」（界面语言设成 en-US 也一样，s15-E2 实测），
  // AM/PM 这条路暂时走不到；哪天渲染变了就会露出来——所以只记建议，不计入应修。
  const Z6 = "【建议 Z6·潜伏】AM/PM 不参与比较（界面目前渲染成 上午/下午，走不到这条路）";
  check(!pivotLabelMatchesItem("1/5/2026 2:30 AM", "1/5/2026 2:30 PM"), `D1 标签 1/5/2026 2:30 AM 与 1/5/2026 2:30 PM 是同一天的两个时刻，不应互认 —— ${Z6}`);
  const ampm: Row[] = [["1/5/2026 9:00 AM", "东区", 120], ["1/5/2026 9:00 PM", "东区", 200]];
  r = totalOf(ampm, "1/5/2026 9:00 AM", "日期");
  check(r.total === 120, `D2 页字段选 1/5/2026 9:00 AM：应 东区 120，实际 ${JSON.stringify(r)} —— ${Z6}：把 9:00 PM 的行也筛进来了`);
  check(pivotLabelMatchesItem("1/5/2026 2:30 PM", "2026-01-05T14:30:00"), `D3 读回：ISO 时刻 2026-01-05T14:30:00 应对得上显示文本 1/5/2026 2:30 PM —— ${Z6}：PM 没换算成 24 小时，读回后筛选无行`);
  check(pivotLabelMatchesItem("1/5/2026 12:30 AM", "2026-01-05T00:30:00"), `D4 读回：12:30 AM 应对得上 2026-01-05T00:30:00 —— ${Z6}`);

  /* ---------- E. 观察（不计分）：12 小时制的 上午/下午 标签不进日期解析 ---------- */
  const noon = "1/5/2026 2:30 下午";
  console.log(`INFO: pivotLabelMatchesItem(${JSON.stringify(noon)}, "2026-01-05T14:30:00") = ${pivotLabelMatchesItem(noon, "2026-01-05T14:30:00")}；与 "1/5/2026 2:30 上午" 互认 = ${pivotLabelMatchesItem("1/5/2026 2:30 上午", noon)} —— 时刻尾巴的正则只认 AM/PM，上午/下午 标签不解析：应用内靠精确相等是对的，写出时定义被丢弃（s15-E2 实测）【建议 Z4】`);

  console.log(`\ns14 列口径来源：${ok} 通过 / ${bad} 失败`);
  if (bad) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
