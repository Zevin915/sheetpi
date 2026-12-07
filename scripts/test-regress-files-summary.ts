// 文件读写与汇总的回归测试（不需要浏览器）：CSV 写回显示值、会话恢复保留标签、
// 写回前检查文件是否被别的程序改过、加密文件的中文提示、一次拖入多个文件、CSV 表名清洗。
import ExcelJS from "exceljs";
import {
  fileChangedMessage, SESSION_MAX_DOCS, csvToSnapshot, isOleCompound, numberFormatToDisplay,
  openDroppedFiles, openDroppedFilesAll, pickSessionDocs, planSessionDocs, safeSheetName, snapshotToCsv, stampChanged,
  writeFileRef, saveSession, loadSession, type FileRef, type SessionDoc,
} from "../src/files";
import { snapshotToXlsx, xlsxToSnapshot } from "../src/convert";
import { setLangPref } from "../src/i18n";

// 冲突提示在双语重构后改成按当前语言取值的函数：这里固定用中文比对
setLangPref("zh-CN");
const FILE_CHANGED_MESSAGE = fileChangedMessage();

let ok = 0, fail = 0;
function assert(cond: any, msg: string, extra?: any) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg, extra === undefined ? "" : extra); }
}
function ab(buf: any): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}
async function rejects(fn: () => Promise<any>): Promise<string> {
  try { await fn(); } catch (e: any) { return String(e?.message ?? e); }
  return "";
}

/* ---------- 2.12 CSV 写回输出显示值 ---------- */

function testNumberFormat() {
  assert(numberFormatToDisplay(45292, "yyyy-mm-dd") === "2024-01-01", "日期格式 yyyy-mm-dd → 2024-01-01", numberFormatToDisplay(45292, "yyyy-mm-dd"));
  assert(numberFormatToDisplay(45292.5625, "yyyy-mm-dd hh:mm") === "2024-01-01 13:30", "日期时间 yyyy-mm-dd hh:mm → 2024-01-01 13:30", numberFormatToDisplay(45292.5625, "yyyy-mm-dd hh:mm"));
  assert(numberFormatToDisplay(45292, "yyyy/m/d") === "2024/1/1", "日期 yyyy/m/d → 2024/1/1", numberFormatToDisplay(45292, "yyyy/m/d"));
  assert(numberFormatToDisplay(45292, 'yyyy"年"m"月"d"日"') === "2024年1月1日", "中文日期格式", numberFormatToDisplay(45292, 'yyyy"年"m"月"d"日"'));
  assert(numberFormatToDisplay(45292.5625, "m/d/yy h:mm AM/PM") === "1/1/24 1:30 PM", "12 小时制时间", numberFormatToDisplay(45292.5625, "m/d/yy h:mm AM/PM"));
  assert(numberFormatToDisplay(45292, "[$-409]yyyy-mm-dd") === "2024-01-01", "区域标记 [$ -409] 不影响显示", numberFormatToDisplay(45292, "[$-409]yyyy-mm-dd"));

  assert(numberFormatToDisplay(0.125, "0.00%") === "12.50%", "百分比 0.125 + 0.00% → 12.50%", numberFormatToDisplay(0.125, "0.00%"));
  assert(numberFormatToDisplay(0.125, "0%") === "13%", "百分比 0% → 13%", numberFormatToDisplay(0.125, "0%"));
  assert(numberFormatToDisplay(1, '0.0"%"') === "100.0%", "引号里的百分号（0.0\"%\"）", numberFormatToDisplay(1, '0.0"%"'));

  assert(numberFormatToDisplay(1234567.891, "#,##0.00") === "1,234,567.89", "千分位 #,##0.00", numberFormatToDisplay(1234567.891, "#,##0.00"));
  assert(numberFormatToDisplay(1234567.891, "#,##0") === "1,234,568", "千分位整数 #,##0 四舍五入", numberFormatToDisplay(1234567.891, "#,##0"));
  assert(numberFormatToDisplay(1234.5, "0.00") === "1234.50", "普通两位小数不分组", numberFormatToDisplay(1234.5, "0.00"));
  assert(numberFormatToDisplay(1234.5, "¥#,##0.00") === "¥1,234.50", "货币符号 ¥", numberFormatToDisplay(1234.5, "¥#,##0.00"));
  assert(numberFormatToDisplay(1234.5, "[$¥-804]#,##0.00") === "¥1,234.50", "货币 [$¥-804]", numberFormatToDisplay(1234.5, "[$¥-804]#,##0.00"));
  assert(numberFormatToDisplay(-1234.5, "#,##0.00;[Red](#,##0.00)") === "(1,234.50)", "负数分段显示括号", numberFormatToDisplay(-1234.5, "#,##0.00;[Red](#,##0.00)"));
  assert(numberFormatToDisplay(-1234.5, "#,##0.00") === "-1,234.50", "单段格式负数带负号", numberFormatToDisplay(-1234.5, "#,##0.00"));
  assert(numberFormatToDisplay(0, "0.00") === "0.00", "零显示 0.00", numberFormatToDisplay(0, "0.00"));

  assert(numberFormatToDisplay(45292, "General") === null, "General 不转换");
  assert(numberFormatToDisplay(45292, "@") === null, "文本格式 @ 不转换");
  assert(numberFormatToDisplay(1234.5, "0.00E+00") === null, "科学计数法退回原始值");
}

async function testCsvDisplayValues() {
  // 走真实链路：exceljs 写 xlsx（带数字格式）→ 导入成快照 → snapshotToCsv
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("S");
  ws.getCell("A1").value = "日期"; ws.getCell("B1").value = "比例"; ws.getCell("C1").value = "金额";
  ws.getCell("A2").value = new Date(Date.UTC(2024, 0, 1)); ws.getCell("A2").numFmt = "yyyy-mm-dd";
  ws.getCell("B2").value = 0.125; ws.getCell("B2").numFmt = "0.00%";
  ws.getCell("C2").value = 1234567.891; ws.getCell("C2").numFmt = "#,##0.00";
  ws.getCell("A3").value = 45292.5625; ws.getCell("A3").numFmt = "yyyy-mm-dd hh:mm";
  const snap: any = await xlsxToSnapshot(ab(await wb.xlsx.writeBuffer()));
  const out = snapshotToCsv(snap);
  const lines = out.replace(/^\uFEFF/, "").split("\r\n");
  assert(lines[0] === "日期,比例,金额", "CSV 表头不变", lines[0]);
  assert(lines[1] === '2024-01-01,12.50%,"1,234,567.89"', "CSV 写日期/百分比/千分位的显示值", lines[1]);
  assert(lines[2] === "2024-01-01 13:30,,", "CSV 写带时间的日期显示值", lines[2]);

  // 没有格式信息时仍写原始值（纯函数吞不下信息，不能凭数值猜）
  const plain = snapshotToCsv({ sheets: [{ id: "s", name: "S", cellData: { 0: { 0: { v: 45292, t: 2 }, 1: { v: 0.125, t: 2 } } } }] });
  assert(plain.replace(/^\uFEFF/, "") === "45292,0.125", "快照没有格式信息时写原始值（保持旧行为）", plain);

  // 快照用内联样式对象（Univer 活动快照）也要认
  const inline = snapshotToCsv({ sheets: [{ id: "s", name: "S", cellData: { 0: { 0: { v: 0.125, t: 2, s: { n: { pattern: "0.00%" } } } } } }] });
  assert(inline.replace(/^\uFEFF/, "") === "12.50%", "内联样式对象里的数字格式生效", inline);

  // CSV 往返：写出的是显示值，重新读入不应变成乱码/空
  const back: any = csvToSnapshot("out.csv", new TextEncoder().encode(out).buffer as ArrayBuffer);
  const bcd = back.sheets[0].cellData;
  assert(bcd[1][0].v === "2024-01-01" && bcd[1][1].v === "12.50%", "写出的显示值能被 CSV 读回", JSON.stringify(bcd[1]));
}

/* ---------- 2.25 会话恢复保留全部标签 ---------- */

function doc(name: string, dirty = false): SessionDoc {
  return { name, ref: null, snapshot: { sheets: [] }, dirty, key: `${name}-key` };
}

function testPickSessionDocs() {
  const five = Array.from({ length: 5 }, (_, i) => doc(`d${i}`));
  assert(pickSessionDocs(five, "d0").length === 5, "5 个标签全部保留");

  const eight = Array.from({ length: 8 }, (_, i) => doc(`d${i}`));
  const kept = pickSessionDocs(eight, "d0");
  assert(kept.length === 8, "8 个标签全部保留（旧实现只留 5 个）", kept.map((d) => d.name).join(","));
  assert(kept.every((d, i) => d.name === `d${i}`), "保留顺序与标签顺序一致");

  // 超过上限：脏标签和当前标签必须在
  const many = Array.from({ length: SESSION_MAX_DOCS + 10 }, (_, i) => doc(`t${i}`));
  many[SESSION_MAX_DOCS + 5].dirty = true;
  const kept2 = pickSessionDocs(many, `t${SESSION_MAX_DOCS + 8}`);
  assert(kept2.length === SESSION_MAX_DOCS, `超过上限时最多保留 ${SESSION_MAX_DOCS} 个`, kept2.length);
  assert(kept2.some((d) => d.name === `t${SESSION_MAX_DOCS + 5}`), "第 56 个标签有未保存修改 → 优先保留");
  assert(kept2.some((d) => d.name === `t${SESSION_MAX_DOCS + 8}`), "第 59 个标签是当前标签 → 优先保留");
  assert(kept2[0].name === "t0" && kept2[1].name === "t1", "其余名额按标签顺序补齐");

  // 脏标签比上限还多：数量上限是硬约束，按顺序保留到上限（脏标签排在干净标签前面）
  const allDirty = Array.from({ length: SESSION_MAX_DOCS + 3 }, (_, i) => doc(`x${i}`, true));
  const keptDirty = pickSessionDocs(allDirty, "x0");
  assert(keptDirty.length === SESSION_MAX_DOCS, `脏标签超过数量上限时保留 ${SESSION_MAX_DOCS} 个`, keptDirty.length);
  assert(keptDirty[0].name === "x0" && keptDirty.every((d) => d.dirty), "保留的是靠前的脏标签");

  // 快照总量上限：当前标签自己放不下时只跳过它，其余标签照常保留（报告 2.25 的“一起不受保护”）
  const big = doc("big", true);
  const small = doc("small");
  const plan = planSessionDocs([big, small], "big", { maxCells: 100, cells: (d) => d.name === "big" ? 1000 : 10 });
  assert(plan.kept.length === 1 && plan.kept[0].name === "small", "当前标签自己放不下 → 跳过它，干净标签照常保存", plan.kept.map((d) => d.name).join(","));
  assert(plan.skippedActive, "当前标签放不下时 skippedActive 为 true");
  assert(plan.skippedKeys.includes("big-key"), "放不下的当前标签出现在 skippedKeys", plan.skippedKeys.join(","));
}

/* ---------- 2.25 会话预算：个别大标签不能连累其它标签 ---------- */

const bigDoc = (name: string, dirty = false) => ({ ...doc(name, dirty), snapshot: { __stats: { cells: 550_000 } } });
const cellOf = (d: SessionDoc) => Number(d.snapshot?.__stats?.cells ?? 1);

function testSessionBudget() {
  const budget = 500_000;
  const opts = { maxCells: budget, cells: cellOf };

  // QA 的场景：3 个小标签 + 一个 55 万格的脏标签 + 新开的小标签
  const docs1: SessionDoc[] = [doc("SmallA"), doc("SmallB"), doc("SmallC"), bigDoc("BigDirty", true), doc("SmallD")];
  const p1 = planSessionDocs(docs1, "SmallD", opts);
  const names1 = p1.kept.map((d) => d.name);
  assert(names1.join(",") === "SmallA,SmallB,SmallC,SmallD", "脏的大标签只跳过自己，其余标签全部保存", names1.join(","));
  assert(!names1.includes("BigDirty"), "55 万格的脏标签不写进会话");
  assert(p1.skippedKeys.includes("BigDirty-key"), "被跳过的大标签出现在 skippedKeys", p1.skippedKeys.join(","));
  assert(!p1.skippedActive, "当前标签放得下 → skippedActive 为 false");

  // 当前标签自己就放不下：其它小标签照常保存，但 skippedActive=true
  const docs2: SessionDoc[] = [doc("S1"), bigDoc("CurrentBig"), doc("S2")];
  const p2 = planSessionDocs(docs2, "CurrentBig", opts);
  assert(p2.kept.map((d) => d.name).join(",") === "S1,S2", "当前标签超预算时其它标签照常保存", p2.kept.map((d) => d.name).join(","));
  assert(p2.skippedActive && p2.skippedKeys.includes("CurrentBig-key"), "当前标签放不下 → skippedActive 且进 skippedKeys");

  // 多个大标签：都出现在 skippedKeys，小标签不受影响
  const docs3: SessionDoc[] = [bigDoc("B1", true), doc("S1"), bigDoc("B2", true), doc("S2")];
  const p3 = planSessionDocs(docs3, "S1", opts);
  assert(p3.kept.map((d) => d.name).join(",") === "S1,S2", "多个大标签时小标签全部保留", p3.kept.map((d) => d.name).join(","));
  assert(p3.skippedKeys.sort().join(",") === "B1-key,B2-key", "多个大标签都进 skippedKeys", p3.skippedKeys.join(","));

  // 预算恰好放得下（等于预算不算超）；放不下的那个跳过
  const exact = planSessionDocs([doc("A"), doc("B")], "A", { maxCells: 2, cells: () => 1 });
  assert(exact.kept.length === 2, "总量正好等于预算时都保留", exact.kept.length);
  const over = planSessionDocs([doc("A"), doc("B")], "A", { maxCells: 1, cells: () => 1 });
  assert(over.kept.length === 1 && over.kept[0].name === "A", "超预算的标签逐个跳过，不放宽总量", over.kept.map((d) => d.name).join(","));

  // 数量上限导致的跳过不算“太大”，不进 skippedKeys
  const many = Array.from({ length: SESSION_MAX_DOCS + 5 }, (_, i) => doc(`m${i}`));
  const pm = planSessionDocs(many, "m0", opts);
  assert(pm.kept.length === SESSION_MAX_DOCS && pm.skippedKeys.length === 0, "数量上限导致的跳过不进 skippedKeys", `${pm.kept.length}/${pm.skippedKeys.length}`);

  // 最近使用顺序：recentKeys 里的脏标签优先占用预算
  const r1: SessionDoc = { ...doc("R1", true), snapshot: { __stats: { cells: 300_000 } } };
  const r2: SessionDoc = { ...doc("R2", true), snapshot: { __stats: { cells: 300_000 } } };
  const pr = planSessionDocs([r1, r2], undefined, { maxCells: budget, cells: cellOf, recentKeys: ["R2-key", "R1-key"] });
  assert(pr.kept.length === 1 && pr.kept[0].name === "R2", "最近使用过的脏标签先占预算", pr.kept.map((d) => d.name).join(","));
}

/* ---------- 2.26 写回前检查文件是否被别的程序改过 ---------- */
function mockHandle(name: string, content: string, mtime: number) {
  const state = { content, mtime };
  const enc = new TextEncoder();
  const handle: any = {
    name,
    getFile: async () => {
      const bytes = enc.encode(state.content);
      return {
        name, size: bytes.byteLength, lastModified: state.mtime,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      };
    },
    createWritable: async () => ({
      write: async (b: Uint8Array) => { state.content = new TextDecoder().decode(b); state.mtime += 1000; },
      close: async () => {},
    }),
  };
  return { handle, state };
}

const oneSheet = (text: string) => ({ sheets: [{ id: "s", name: "S", cellData: { 0: { 0: { v: text } } } }] });

async function testWriteConflict() {
  assert(!stampChanged(null, { mtime: 1, size: 1 }), "没有记录身份戳时不判定冲突");
  assert(!stampChanged({ mtime: 1, size: 1 }, null), "读不到当前身份戳时不判定冲突");
  assert(!stampChanged({ mtime: 1, size: 1 }, { mtime: 1, size: 1 }), "修改时间与大小都相同 → 无冲突");
  assert(stampChanged({ mtime: 1, size: 1 }, { mtime: 2, size: 1 }), "修改时间变了 → 冲突");
  assert(stampChanged({ mtime: 1, size: 1 }, { mtime: 1, size: 2 }), "大小变了 → 冲突");

  const { handle, state } = mockHandle("a.csv", "原内容", 1000);
  const ref: FileRef = { name: "a.csv", handle, stamp: { mtime: 1000, size: new TextEncoder().encode("原内容").byteLength } };

  // 没被别人改过：正常写回，并刷新身份戳
  const wrote = await writeFileRef(ref, oneSheet("新内容"));
  assert(wrote === true && state.content === "新内容", "文件没被改过时正常写回", state.content);
  assert(!!ref.stamp && ref.stamp.mtime === state.mtime, "写回成功后刷新身份戳", ref.stamp);

  // 别的程序改了文件（在 SheetPi 之外保存）：不覆盖，并给出明确提示
  state.mtime += 5000;
  state.content = "WPS 保存的内容";
  const before = state.content;
  const msg = await rejects(() => writeFileRef(ref, oneSheet("SheetPi 旧内容")));
  assert(msg === FILE_CHANGED_MESSAGE, "文件被别的程序改过 → 抛出明确的冲突提示", msg);
  let code = "";
  try { await writeFileRef(ref, oneSheet("SheetPi 旧内容")); } catch (e: any) { code = String(e?.code ?? ""); }
  assert(code === "FILE_CHANGED", "冲突错误带 FILE_CHANGED code，方便上层区分并询问是否覆盖", code);
  assert(state.content === before, "冲突时不覆盖文件", state.content);
  assert(/其他程序|其它程序/.test(FILE_CHANGED_MESSAGE) && /保存/.test(FILE_CHANGED_MESSAGE), "提示里说清是文件被改过、保存已取消");

  // 用户确认覆盖：force 跳过检查
  const forced = await writeFileRef(ref, oneSheet("确认覆盖"), { force: true });
  assert(forced && state.content === "确认覆盖", "用户确认后可以强制覆盖", state.content);
  assert(!!ref.stamp && ref.stamp.mtime === state.mtime, "强制覆盖后刷新身份戳");

  // 只改大小也要拦住
  const h2 = mockHandle("b.csv", "abc", 2000);
  const ref2: FileRef = { name: "b.csv", handle: h2.handle, stamp: { mtime: 2000, size: 3 } };
  h2.state.content = "abcd";
  const msg2 = await rejects(() => writeFileRef(ref2, oneSheet("x")));
  assert(msg2 === FILE_CHANGED_MESSAGE, "文件大小变了也拦截", msg2);

  // 没有 path/handle：返回 false，交给上层走另存为
  assert((await writeFileRef({ name: "c.csv" }, oneSheet("x"))) === false, "没有可写引用时返回 false");
}

/* ---------- 2.25 saveSession 真的把全部标签写进 IndexedDB ---------- */

/** 极简 IndexedDB 假实现：只够 files.ts 的 open/get/put/delete 用（Node 里没有 IndexedDB） */
function installFakeIndexedDB() {
  const stores = new Map<string, Map<string, any>>();
  const db: any = {
    objectStoreNames: { contains: (n: string) => stores.has(n) },
    createObjectStore: (n: string) => { stores.set(n, new Map()); },
    transaction: (n: string) => {
      if (!stores.has(n)) stores.set(n, new Map());
      const store = stores.get(n)!;
      return {
        objectStore: () => ({
          put: (v: any, k: string) => { store.set(k, v); },
          delete: (k: string) => { store.delete(k); },
          get: (k: string) => {
            const req: any = {};
            setTimeout(() => { req.result = store.get(k); req.onsuccess?.(); }, 0);
            return req;
          },
          getAll: () => {
            const req: any = {};
            setTimeout(() => { req.result = [...store.values()]; req.onsuccess?.(); }, 0);
            return req;
          },
        }),
        set oncomplete(fn: () => void) { setTimeout(fn, 0); },
        set onerror(_fn: () => void) { /* ignore */ },
        set onabort(_fn: () => void) { /* ignore */ },
      };
    },
    close: () => {},
  };
  (globalThis as any).indexedDB = {
    open: () => {
      const req: any = {};
      setTimeout(() => {
        req.result = db;
        if (!stores.has("session")) req.onupgradeneeded?.();
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  return stores;
}

async function testSaveSession() {
  installFakeIndexedDB();
  const list = Array.from({ length: 15 }, (_, i) => doc(`s${i}`));
  const r = await saveSession(list, "s3");
  const sess = await loadSession();
  assert(r.saved === 15 && r.total === 15, "15 个标签全部写进会话（旧实现只写 5 个）", JSON.stringify(r));
  assert((sess?.docs.length ?? 0) === 15 && sess?.activeName === "s3", "读回来的标签数正确", sess?.docs.length);

  const many = Array.from({ length: SESSION_MAX_DOCS + 5 }, (_, i) => doc(`m${i}`));
  many[SESSION_MAX_DOCS + 2].dirty = true;
  const r2 = await saveSession(many, `m${SESSION_MAX_DOCS + 4}`);
  const sess2 = await loadSession();
  const names = (sess2?.docs ?? []).map((d) => d.name);
  assert(r2.saved === SESSION_MAX_DOCS && r2.total === many.length, `超过上限时保存 ${SESSION_MAX_DOCS} 个`, JSON.stringify(r2));
  assert(names.includes(`m${SESSION_MAX_DOCS + 2}`), "有未保存修改的后排标签被保存");
  assert(names.includes(`m${SESSION_MAX_DOCS + 4}`), "当前标签被保存");

  // QA 场景：一个 55 万格的脏标签不能连累其它小标签
  const mixed: SessionDoc[] = [doc("SmallA"), doc("SmallC"), bigDoc("BigDirty", true), doc("SmallD")];
  const r3 = await saveSession(mixed, "SmallD");
  const sess3 = await loadSession();
  const names3 = (sess3?.docs ?? []).map((d) => d.name);
  assert(r3.saved === 3 && r3.total === 4, "大标签只跳过自己：saved=3 / total=4", JSON.stringify(r3));
  assert(names3.join(",") === "SmallA,SmallC,SmallD", "会话里是三个小标签，没有大标签", names3.join(","));
  assert(r3.skipped !== true && (r3.skippedKeys ?? []).includes("BigDirty-key"), "skipped 不为 true，大标签进 skippedKeys", JSON.stringify(r3));

  // 当前标签自己放不下：其它标签照常写，skipped=true 保持旧语义
  const curBig: SessionDoc[] = [doc("S1"), bigDoc("CurrentBig"), doc("S2")];
  const r4 = await saveSession(curBig, "CurrentBig");
  const sess4 = await loadSession();
  assert(r4.saved === 2 && r4.skipped === true, "当前标签放不下 → skipped=true，但其它标签仍然保存", JSON.stringify(r4));
  assert((sess4?.docs ?? []).map((d) => d.name).join(",") === "S1,S2", "当前标签放不下时其余标签写进会话", (sess4?.docs ?? []).map((d) => d.name).join(","));
  assert((r4.skippedKeys ?? []).includes("CurrentBig-key"), "当前标签进 skippedKeys", JSON.stringify(r4));

  // 修11：带脏只是因为改了页面（pagesOnly）——这个标记要随恢复点原样存取，刷新后才知道关闭这个标签不必弹确认
  const pageDocs: SessionDoc[] = [{ ...doc("PagesOnly"), dirty: true, pagesOnly: true }, { ...doc("CellsOnly"), dirty: true }, doc("Clean")];
  await saveSession(pageDocs, "CellsOnly");
  const sess5 = await loadSession();
  const byName = new Map((sess5?.docs ?? []).map((d) => [d.name, d]));
  assert(byName.get("PagesOnly")?.pagesOnly === true, "修11：pagesOnly 标记随恢复点保存并能读回");
  assert(byName.get("CellsOnly")?.pagesOnly === undefined && byName.get("Clean")?.pagesOnly === undefined, "修11：没有这个标记的标签读回后仍然是空的");
}

/* ---------- 3.15 加密文件的中文提示 ---------- */

function oleBytes(len = 2048): Uint8Array {
  const bytes = new Uint8Array(len);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return bytes;
}

async function testEncrypted() {
  assert(isOleCompound(oleBytes()), "识别 OLE 复合文档头");
  assert(!isOleCompound(new TextEncoder().encode("PK\u0003\u0004")), "普通 xlsx（ZIP）不误判");
  assert(!isOleCompound(null), "空 buffer 不误判");

  const file = new File([oleBytes()], "加密.xlsx");
  const msg = await rejects(() => openDroppedFiles([file]));
  assert(/[\u4e00-\u9fff]/.test(msg) && /密码|加密/.test(msg), "打开加密 xlsx 给出中文提示", msg);
  assert(!/jszip|central directory/i.test(msg), "不再出现英文技术信息", msg);
}

/* ---------- 3.16 一次拖入多个文件 ---------- */

async function testDropMultiple() {
  const wb1 = new ExcelJS.Workbook();
  wb1.addWorksheet("一").getCell("A1").value = 1;
  const wb2 = new ExcelJS.Workbook();
  wb2.addWorksheet("二").getCell("A1").value = 2;
  const x1 = new File([await wb1.xlsx.writeBuffer()], "one.xlsx");
  const x2 = new File([await wb2.xlsx.writeBuffer()], "two.xlsx");
  const csv = new File([new TextEncoder().encode("a,b\n1,2")], "three.csv");
  const bad = new File([oleBytes()], "bad.xlsx");
  const note = new File([new TextEncoder().encode("hello")], "note.txt");

  const all = await openDroppedFilesAll([x1, x2, csv, bad, note]);
  assert(all.length === 4, "只处理 xlsx/csv，非表格文件忽略", all.map((f) => f.name).join(","));
  assert(all.filter((f) => f.snapshot).length === 3, "三个正常文件都读出了快照", all.map((f) => `${f.name}:${f.snapshot ? "ok" : "err"}`).join(","));
  assert(all[0].name === "one.xlsx" && all[1].name === "two.xlsx" && all[2].name === "three.csv", "顺序与拖入顺序一致");
  const failed = all.find((f) => f.name === "bad.xlsx");
  assert(!!failed?.error && /密码|加密/.test(failed.error), "坏文件带 error 返回，不影响其它文件", failed?.error);

  // 旧函数行为不变：只返回第一个
  const first = await openDroppedFiles([x1, x2, csv]);
  assert(first?.name === "one.xlsx", "openDroppedFiles 仍然只打开第一个（兼容老调用方）", first?.name);
}

/* ---------- 2.10 CSV 文件名不能直接当工作表名 ---------- */

async function testCsvSheetName() {
  assert(safeSheetName("2024[终版]销售数据.csv") === "2024_终版_销售数据", "非法字符替换成下划线", safeSheetName("2024[终版]销售数据.csv"));
  assert(safeSheetName("a:b*c?d/e\\f.xlsx") === "a_b_c_d_e_f", "全部非法字符都替换", safeSheetName("a:b*c?d/e\\f.xlsx"));
  assert(safeSheetName("一".repeat(40) + ".csv").length === 31, "超过 31 字符截断", safeSheetName("一".repeat(40) + ".csv").length);
  assert(safeSheetName(".csv") === "Sheet1", "空文件名给默认表名", safeSheetName(".csv"));
  assert(safeSheetName("'销售'.csv") === "销售", "去掉首尾单引号", safeSheetName("'销售'.csv"));
  assert(safeSheetName("a".repeat(30) + " b.csv") === "a".repeat(30), "截断落在空格上时不会留下尾随空格", safeSheetName("a".repeat(30) + " b.csv"));
  assert(safeSheetName("   .csv") === "Sheet1", "全空白文件名给默认表名", safeSheetName("   .csv"));

  // 与 convert.ts 导出时的表名校验同规则：非法字符、31 字符上限、非空、首尾无空白
  const validSheetName = (s: string) => s.length > 0 && !/[\\/:*?[\]]/.test(s) && [...s].length <= 31 && s === s.trim();
  const samples = ["2024[终版]销售数据.csv", "a:b*c?d/e\\f.xlsx", "一".repeat(50) + ".csv", ".csv", "'销售'.csv", "a".repeat(30) + " b.csv", "   .csv"];
  for (const raw of samples) {
    const n = safeSheetName(raw);
    assert(validSheetName(n), `safeSheetName(${JSON.stringify(raw.slice(0, 40))}) 通过 convert.ts 的表名校验`, n);
  }

  const snap: any = csvToSnapshot("2024[终版]销售数据.csv", new TextEncoder().encode("a,b\n1,2").buffer as ArrayBuffer);
  const name = snap.sheets[0].name;
  assert(name === "2024_终版_销售数据" && !/[[\]:*?/\\]/.test(name) && name.length <= 31, "CSV 打开后的表名合法", name);

  // 报告里的真实场景：这样的 CSV 打开后另存为 xlsx 不应失败
  const msg = await rejects(() => snapshotToXlsx(snap));
  assert(msg === "", "清洗后的表名可以正常另存为 xlsx", msg);

  const long: any = csvToSnapshot("一".repeat(50) + ".csv", new TextEncoder().encode("a\n1").buffer as ArrayBuffer);
  assert((await rejects(() => snapshotToXlsx(long))) === "", "超长文件名截断后也能另存为");

  // 真实走一遍 convert.ts 的导出校验：每个样本都不能抛错
  for (const raw of samples) {
    const s: any = csvToSnapshot(raw, new TextEncoder().encode("a\n1").buffer as ArrayBuffer);
    const m = await rejects(() => snapshotToXlsx(s));
    assert(m === "", `CSV 表名「${s.sheets[0].name}」可以另存为 xlsx`, m);
  }
}

async function main() {
  testNumberFormat();
  await testCsvDisplayValues();
  testPickSessionDocs();
  testSessionBudget();
  await testSaveSession();
  await testWriteConflict();
  await testEncrypted();
  await testDropMultiple();
  await testCsvSheetName();
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
