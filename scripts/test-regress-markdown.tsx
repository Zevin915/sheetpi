// 回归：AI 回复的 Markdown 渲染不能被“半截”内容卡死（审计报告 1.10）
//
// 背景：模型逐字返回时，文本一定会经过“表头那一行已经到了、分隔行还没到”的状态。渲染函数遇到
//      “以 | 开头、下一行不是分隔行”的行时曾原地不前进，外层循环无限重复，直到页面进程被结束。
// 做法：用 react-dom/server 的 renderToStaticMarkup 渲染各种半截内容。每个用例在内存受限的子线程里跑，
//      卡死时判为“超时 / 内存超限”，不会拖死测试进程；本文件自身就是子线程的入口。
// 运行：pnpm tsx scripts/test-regress-markdown.tsx
import { Worker, isMainThread, parentPort, workerData } from "worker_threads";

type Job = { kind: "one"; text: string } | { kind: "prefixes"; text: string };
type Verdict = { html: string[] } | { error: string };

async function runJob(job: Job): Promise<string[]> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { Markdown } = await import("../src/Markdown");
  const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));
  if (job.kind === "one") return [render(job.text)];
  // 逐字流式：把每一个前缀都渲染一遍（真实模型就是这么到的）
  const out: string[] = [];
  for (let n = 1; n <= job.text.length; n++) out.push(render(job.text.slice(0, n)));
  return out;
}

if (isMainThread) {
  let ok = 0, fail = 0;
  function assert(cond: any, msg: string) {
    if (cond) { ok++; console.log("ok:", msg); }
    else { fail++; console.error("FAIL:", msg); }
  }

  function renderBounded(job: Job, timeoutMs = 5000): Promise<Verdict> {
    return new Promise((resolve) => {
      const w = new Worker(new URL(import.meta.url), { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 128 } });
      let settled = false;
      const done = (v: Verdict) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(v);
        void w.terminate();
      };
      const timer = setTimeout(() => done({ error: `渲染在 ${timeoutMs}ms 内没有返回（疑似死循环）` }), timeoutMs);
      w.on("message", (m: { ok: boolean; html?: string[]; error?: string }) => {
        done(m.ok ? { html: m.html ?? [] } : { error: m.error ?? "未知错误" });
      });
      w.on("error", (e: Error) => done({ error: `渲染线程异常退出（多为内存超限）：${String(e).slice(0, 200)}` }));
    });
  }

  const TABLE_DOC = [
    "已按日期汇总金额，结果如下：",
    "",
    "| 日期 | 金额 |",
    "|---|---|",
    "| 2024-01-01 | 23 |",
    "| 2024-01-02 | 27 |",
    "",
    "以上为汇总结果，已写入新工作表。",
  ].join("\n");

  async function checkOne(label: string, text: string, verify: (html: string) => void) {
    const v = await renderBounded({ kind: "one", text });
    if ("error" in v) { assert(false, `${label}：${v.error}`); return; }
    const html = v.html[0] ?? "";
    assert(true, `${label}：渲染返回（${html.length} 字符）`);
    assert(html.includes('<div class="md">'), `${label}：最外层是 .md 容器`);
    assert(!html.includes("<p></p>"), `${label}：没有空段落`);
    verify(html);
  }

  async function main() {
    // —— 半截内容 ——
    await checkOne("只有表头的表格", "| 日期 | 金额 |", (html) => {
      assert(html.includes("日期") && html.includes("金额"), "只有表头的表格：文字没有丢");
    });
    await checkOne("以 | 开头的普通行", "说明：\n\n| 这一行以竖线开头，但下一行不是表格分隔行\n\n完成。", (html) => {
      assert(html.includes("这一行以竖线开头"), "以 | 开头的普通行：这一行按文字显示");
      assert(html.includes("说明：") && html.includes("完成。"), "以 | 开头的普通行：前后段落都在");
    });
    await checkOne("未闭合的代码块", "示例：\n```js\nfunction add(a, b) {", (html) => {
      assert(html.includes("<pre") && html.includes("function add(a, b) {"), "未闭合的代码块：已到的内容显示为代码");
      assert(html.includes("示例："), "未闭合的代码块：代码块之前的段落还在");
    });
    await checkOne("分隔行只到了一半", "| 日期 | 金额 |\n|-", (html) => {
      assert(html.includes("日期") && html.includes("金额"), "分隔行只到了一半：表头文字没有丢");
    });
    await checkOne("整行只有竖线", "|||||\n|||||\n\n完成。", (html) => {
      assert(html.includes("完成。"), "整行只有竖线：后面的内容还在");
    });
    await checkOne("空内容", "", (html) => {
      assert(html === '<div class="md"></div>', "空内容：只有空容器");
    });

    // —— 完整内容（确认没有改坏正常渲染） ——
    await checkOne("正常的完整表格", "| 区域 | 金额 |\n| --- | --- |\n| 华东 | 100 |\n| 华南 | 200 |", (html) => {
      assert(html.includes("<table>"), "完整的表格：渲染成 table");
      assert(html.includes("<th>区域</th>") && html.includes("<th>金额</th>"), "完整的表格：表头两列");
      const body = html.slice(html.indexOf("<tbody>"), html.indexOf("</tbody>"));
      assert((body.match(/<tr>/g) ?? []).length === 2, "完整的表格：数据 2 行");
      assert(body.includes("<td>华东</td>") && body.includes("<td>200</td>"), "完整的表格：单元格内容正确");
    });
    await checkOne("粗体 + 表格 + 列表 + 行内代码", "**完成**\n\n| 区域 | 金额 |\n| --- | --- |\n| 华东 | 100 |\n\n- 第一项\n\n` =SUM(A1:A2)`", (html) => {
      assert(html.includes("<strong>完成</strong>"), "混合内容：粗体");
      assert((html.match(/<table>/g) ?? []).length === 1 && (html.match(/<tr>/g) ?? []).length === 2, "混合内容：表格 1 张、数据 1 行");
      assert(html.includes("<li>第一项</li>") && html.includes("<code> =SUM(A1:A2)</code>"), "混合内容：列表与行内代码");
    });

    // —— 逐字流式：每个前缀都要能返回 ——
    for (const [label, text] of [["表格回复", TABLE_DOC], ["未闭合到闭合的代码块", "示例代码：\n```js\nfunction add(a, b) {\n  return a + b;\n}\n```\n\n完成。"]] as const) {
      const v = await renderBounded({ kind: "prefixes", text });
      if ("error" in v) { assert(false, `${label} 逐字流式：${v.error}`); continue; }
      assert(v.html.length === text.length, `${label} 逐字流式：${text.length} 个前缀全部返回`);
      assert(v.html.every((h) => !h.includes("<p></p>")), `${label} 逐字流式：没有任何一帧出现空段落`);
      assert(v.html.every((h, n) => h.length < n * 24 + 400), `${label} 逐字流式：输出长度随输入有界（没有成堆重复的段落）`);
      assert(v.html[v.html.length - 1].includes("<table>") || v.html[v.html.length - 1].includes("<pre"), `${label} 逐字流式：最后一帧是完整渲染`);
    }

    console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
    if (fail) process.exit(1);
  }
  main().catch((e) => { console.error(e); process.exit(1); });
} else {
  runJob(workerData as Job)
    .then((html) => parentPort!.postMessage({ ok: true, html }))
    .catch((e: any) => parentPort!.postMessage({ ok: false, error: String(e?.stack ?? e) }));
}
