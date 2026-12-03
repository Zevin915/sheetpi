// AI 伴随偏好读写回归：旧存档补默认值、只有部分字段的存档补齐、非法 trigger 不崩溃、读写往返。
// 只测偏好读写（src/aiPrefs.ts 的 loadAiPrefs / saveAiPrefs / DEFAULT_COMPANION）；
// 浮条本身的行为与 companionDelay 归功能实现，不在本文件测。
//
// 说明：aiPrefs.ts 直接用浏览器的 localStorage；Node 里先挂一个内存版再动态 import。
// 运行：pnpm tsx scripts/test-companion-prefs.ts
const LS_KEY = "sheetpi.ai.prefs.v1";
const KINDS = ["chart", "image", "page", "range", "header", "button"] as const;

let ok = 0, fail = 0;
function assert(cond: any, msg: string, extra?: any) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg, extra === undefined ? "" : JSON.stringify(extra)); }
}

/** 装一个全新的内存版 localStorage（每次调用等于换了一台“新机器”），返回存储内容便于直接塞存档。 */
function freshStorage(): Record<string, string> {
  const store: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
    clear: () => { for (const k of Object.keys(store)) delete store[k]; },
  };
  return store;
}

function companionOf(raw: string | null): any {
  const p: any = JSON.parse(raw ?? "null");
  return p?.companion;
}

async function main() {
  freshStorage();
  const { loadAiPrefs, saveAiPrefs, DEFAULT_COMPANION } = await import("../src/aiPrefs");

  /* ---------- 默认值契约 ---------- */
  assert(DEFAULT_COMPANION.trigger === "2s", "默认值：停留 2 秒");
  assert(KINDS.every((k) => DEFAULT_COMPANION.objects[k] === true) && Object.keys(DEFAULT_COMPANION.objects).length === 6,
    "默认值：六个对象全开", DEFAULT_COMPANION.objects);
  assert(DEFAULT_COMPANION.tellAi === true, "默认值：把停留位置告诉 AI 开");

  /* ---------- 旧存档：没有 companion 字段 ---------- */
  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 4, enabled: true, model: "deepseek-flash", nickname: "旧存档" }));
  let p = loadAiPrefs();
  assert(p.companion?.trigger === "2s", "旧存档（无 companion 字段）：触发时机补成停留 2 秒", p.companion);
  assert(KINDS.every((k) => p.companion.objects[k] === true), "旧存档（无 companion 字段）：六个对象补成全开", p.companion.objects);
  assert(p.companion.tellAi === true, "旧存档（无 companion 字段）：tellAi 补成开");
  assert(p.nickname === "旧存档", "旧存档：其余字段原样保留");

  /* ---------- 空存档 ---------- */
  freshStorage();
  p = loadAiPrefs();
  assert(p.companion.trigger === "2s" && KINDS.every((k) => p.companion.objects[k]) && p.companion.tellAi === true,
    "空存档：读出来是完整默认值", p.companion);

  /* ---------- 只有部分字段：补齐缺的 ---------- */
  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { trigger: "5s", objects: { chart: false } } }));
  p = loadAiPrefs();
  assert(p.companion.trigger === "5s", "部分存档：用户改过的 trigger 保留（5s）");
  assert(p.companion.objects.chart === false, "部分存档：用户关过的对象保留（图表关）");
  assert(KINDS.filter((k) => k !== "chart").every((k) => p.companion.objects[k] === true), "部分存档：没提到的对象补成开", p.companion.objects);
  assert(p.companion.tellAi === true, "部分存档：没提到的 tellAi 补成开");

  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { objects: { range: false } } }));
  p = loadAiPrefs();
  assert(p.companion.trigger === "2s", "只有 objects 的存档：trigger 补成默认 2 秒");
  assert(p.companion.objects.range === false && KINDS.filter((k) => k !== "range").every((k) => p.companion.objects[k]),
    "只有 objects 的存档：数据区域关、其余开", p.companion.objects);

  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { tellAi: false } }));
  p = loadAiPrefs();
  assert(p.companion.tellAi === false && p.companion.trigger === "2s" && KINDS.every((k) => p.companion.objects[k]),
    "只有 tellAi 的存档：关保留，其余补默认", p.companion);

  /* ---------- 非法 / 缺失值：不崩溃 ---------- */
  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: null }));
  p = loadAiPrefs();
  assert(p.companion.trigger === "2s" && KINDS.every((k) => p.companion.objects[k]) && p.companion.tellAi === true,
    "companion=null：补成完整默认值", p.companion);

  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { objects: null } }));
  p = loadAiPrefs();
  assert(KINDS.every((k) => p.companion.objects[k] === true), "objects=null：六个对象补成全开", p.companion.objects);

  for (const [label, trigger] of [["空字符串", ""], ["null", null]] as const) {
    freshStorage();
    localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { trigger } }));
    p = loadAiPrefs();
    assert(p.companion.trigger === "2s", `非法 trigger（${label}）：不崩溃，按默认停留 2 秒`, p.companion);
  }

  // 真值的非法值（数字、对象、布尔）也绝不抛异常，并且归位成默认的“停留 2 秒”
  for (const trigger of [123, { x: 1 }, true, "3s", "OFF"]) {
    let threw: any = null;
    let q: any = null;
    freshStorage();
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { trigger } }));
      q = loadAiPrefs();
    } catch (e) { threw = e; }
    assert(!threw && q && q.companion && q.companion.trigger === "2s"
      && KINDS.every((k) => q.companion.objects[k] === true) && q.companion.tellAi === true,
      `非法 trigger（${JSON.stringify(trigger)}）：不崩溃，归位成停留 2 秒、其余默认`, threw ? String(threw) : q?.companion);
  }

  // 对象开关不是布尔值时回到默认（全开）；tellAi 不是布尔值时回到默认（开）
  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { trigger: "instant", objects: { chart: "no", image: 0, page: 1, range: null, header: false }, tellAi: "yes" } }));
  p = loadAiPrefs();
  assert(p.companion.trigger === "instant" && p.companion.objects.chart === true && p.companion.objects.image === true
    && p.companion.objects.page === true && p.companion.objects.range === true && p.companion.objects.header === false && p.companion.objects.button === true
    && p.companion.tellAi === true,
    "非布尔的开关归位：非法值回默认，合法的 false 保留", p.companion);

  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: 123 }));
  let threw2: any = null;
  try { p = loadAiPrefs(); } catch (e) { threw2 = e; }
  assert(!threw2 && p.companion.trigger === "2s" && KINDS.every((k) => p.companion.objects[k]),
    "companion=数字：不崩溃，整体补默认", threw2 ? String(threw2) : p.companion);

  freshStorage();
  localStorage.setItem(LS_KEY, "不是{合法的JSON");
  let threw3: any = null;
  try { p = loadAiPrefs(); } catch (e) { threw3 = e; }
  assert(!threw3 && p.companion.trigger === "2s" && KINDS.every((k) => p.companion.objects[k]) && p.companion.tellAi === true,
    "存档是坏 JSON：不崩溃，按默认值", threw3 ? String(threw3) : p.companion);

  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { trigger: "off", objects: { header: false, button: false }, tellAi: "yes" } }));
  p = loadAiPrefs();
  assert(p.companion.tellAi === true, "tellAi 是非布尔（\"yes\"）：按默认开", p.companion);
  assert(p.companion.trigger === "off" && p.companion.objects.header === false, "同一存档里合法字段照常生效");

  /* ---------- 读写往返 ---------- */
  freshStorage();
  p = loadAiPrefs();
  p.companion.trigger = "off";
  p.companion.objects.header = false;
  p.companion.tellAi = false;
  saveAiPrefs(p);
  const p2 = loadAiPrefs();
  assert(p2.companion.trigger === "off" && p2.companion.objects.header === false && p2.companion.tellAi === false,
    "读写往返：改过的字段保留", p2.companion);
  assert(p2.companion.objects.chart === true && p2.companion.objects.range === true, "读写往返：没动的字段不丢", p2.companion.objects);

  /* ---------- 默认值对象不被读档污染 ---------- */
  freshStorage();
  localStorage.setItem(LS_KEY, JSON.stringify({ __v: 5, companion: { trigger: "off", objects: { chart: false, image: false, page: false } } }));
  p = loadAiPrefs();
  assert(p.companion.objects.chart === false, "读档：存档里的关闭生效");
  assert(DEFAULT_COMPANION.trigger === "2s" && KINDS.every((k) => DEFAULT_COMPANION.objects[k] === true) && DEFAULT_COMPANION.tellAi === true,
    "读档后 DEFAULT_COMPANION 本身不被污染", DEFAULT_COMPANION);
  freshStorage();
  const p3 = loadAiPrefs();
  assert(p3.companion.trigger === "2s" && KINDS.every((k) => p3.companion.objects[k] === true),
    "换一台“新机器”再读：仍是默认值", p3.companion);

  /* ---------- localStorage 里落盘的内容 ---------- */
  freshStorage();
  p = loadAiPrefs();
  p.companion.trigger = "5s";
  saveAiPrefs(p);
  const saved = companionOf(localStorage.getItem(LS_KEY));
  assert(saved?.trigger === "5s" && saved?.objects && typeof saved?.tellAi === "boolean",
    "落盘：companion 完整写进 sheetpi.ai.prefs.v1", saved);

  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
