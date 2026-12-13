import { useEffect, useMemo, useRef } from "react";
import { IconArrowLeft, IconTrash, IconDownload } from "@tabler/icons-react";
import type { PageDoc } from "./pages";
import { parseA1Range } from "./cellRef";
import { useT, t as tt } from "./i18n";
import { appConfirm } from "./appConfirm";

/**
 * 页面截图桥（页面内）：
 * 页面运行在 sandbox="allow-scripts"（不透明源）里，html2canvas 在页面内无法工作——它要先在页面里
 * 再建一个子 iframe 来排版克隆的文档，而沙箱的子孙框架按规范必须继承不透明源，页面永远读不到。
 * 所以页面不做截图：把当前 DOM 序列化后发给宿主，由宿主在隐藏的、禁用脚本的同源 iframe 里截图。
 * 序列化规则：去掉 script/iframe/object/embed/noscript；canvas 换成 data:image 的 img；blob: 图片尽量转 data:。
 */
const CAPTURE_BRIDGE = `<script>(function(){
window.addEventListener('message',function(e){var d=e.data||{};if(!d||d.type!=='sheetpi:capture')return;
var to=e.source;
function reply(p){try{if(to)to.postMessage(p,'*');}catch(_){}}
function fail(err){reply({type:'sheetpi:capture-dom',ok:false,error:String((err&&err.message)||err||'页面导出失败')});}
function readAsDataUrl(blob){return new Promise(function(res,rej){var r=new FileReader();r.onload=function(){res(String(r.result||''));};r.onerror=function(){rej(r.error||new Error('读取失败'));};r.readAsDataURL(blob);});}
function isTransparent(c){return !c||c==='transparent'||c==='rgba(0, 0, 0, 0)';}
try{
var clone=document.documentElement.cloneNode(true);
var drop=clone.querySelectorAll('script,iframe,object,embed,noscript');
for(var i=0;i<drop.length;i++){if(drop[i].parentNode)drop[i].parentNode.removeChild(drop[i]);}
var srcs=document.querySelectorAll('canvas'),dsts=clone.querySelectorAll('canvas');
for(var j=0;j<srcs.length;j++){
  var cv=srcs[j],old=dsts[j];
  try{
    var url=cv.toDataURL('image/png');
    if(!url)continue;
    var img=document.createElement('img');
    for(var a=0;a<cv.attributes.length;a++)img.setAttribute(cv.attributes[a].name,cv.attributes[a].value);
    img.width=cv.width||cv.clientWidth||0;
    img.height=cv.height||cv.clientHeight||0;
    img.src=url;
    if(old&&old.parentNode)old.parentNode.replaceChild(img,old);
  }catch(_){/* 画布被污染：保留原节点 */}
}
var imgs=clone.querySelectorAll('img'),jobs=[];
for(var k=0;k<imgs.length;k++){(function(im){
  var s=String(im.getAttribute('src')||'');
  if(!/^blob:/i.test(s))return;
  jobs.push(fetch(s).then(function(r){return r.blob();}).then(readAsDataUrl).then(function(u){
    if(u)im.setAttribute('src',u);
  }).catch(function(){}));
})(imgs[k]);}
Promise.all(jobs).then(function(){
  var de=document.documentElement,body=document.body||de;
  var w=Math.max(de.scrollWidth||0,de.clientWidth||0,body.scrollWidth||0,body.clientWidth||0,window.innerWidth||0);
  var h=Math.max(de.scrollHeight||0,de.clientHeight||0,body.scrollHeight||0,body.clientHeight||0,window.innerHeight||0);
  var bg='';
  try{bg=getComputedStyle(body).backgroundColor||'';}catch(_){}
  if(isTransparent(bg)){try{bg=getComputedStyle(de).backgroundColor||'';}catch(_){}}
  if(isTransparent(bg))bg='#ffffff';
  reply({type:'sheetpi:capture-dom',ok:true,html:'<!doctype html>'+clone.outerHTML,width:Math.max(1,Math.round(w)),height:Math.max(1,Math.round(h)),background:bg});
});
}catch(err){fail(err);}
});})();<\/script>`;

function withCaptureBridge(html: string): string {
  const raw = String(html || "");
  if (raw.includes("</head>")) return raw.replace("</head>", CAPTURE_BRIDGE + "</head>");
  return CAPTURE_BRIDGE + raw;
}

/**
 * 数据桥鉴权：页面自己用 parent.postMessage 发请求，注入的脚本不改页面代码，只在页面发出的
 * sheetpi:* 消息上补一个本次 srcdoc 的随机 token（包装 window.parent / window.top 的 postMessage）。
 * 顶层导航后新文档没有这段脚本，发来的消息缺 token 会被宿主拒收。
 */
function tokenBridgeScript(token: string): string {
  return `<script>(function(){
var T=${JSON.stringify(token)};
function tag(m){
  if(!m||typeof m!=='object'||typeof m.type!=='string'||m.type.indexOf('sheetpi:')!==0)return m;
  var c={};for(var k in m)if(Object.prototype.hasOwnProperty.call(m,k))c[k]=m[k];
  c.token=T;return c;
}
function wrap(w){
  try{return new Proxy(w,{get:function(t,p){
    if(p==='postMessage')return function(m,o){return t.postMessage(tag(m),o);};
    var v=Reflect.get(t,p);return typeof v==='function'?v.bind(t):v;
  }});}catch(_){return w;}
}
try{
  if(window.parent&&window.parent!==window){
    var p=wrap(window.parent);
    try{window.parent=p;}catch(_){try{Object.defineProperty(window,'parent',{value:p,configurable:true});}catch(__){}}
    try{if(window.top&&window.top!==window)window.top=p;}catch(_){}
  }
}catch(_){}
})();<\/script>`;
}

/** 把 token 脚本放在能最早执行的位置（head 开头；没有 head 就紧跟 doctype），页面自己的脚本截获不到原 parent */
function withTokenBridge(html: string, token: string): string {
  const raw = String(html || "");
  const tag = tokenBridgeScript(token);
  const head = /<head[^>]*>/i.exec(raw);
  if (head) { const at = head.index + head[0].length; return raw.slice(0, at) + tag + raw.slice(at); }
  const doctype = /<!doctype[^>]*>/i.exec(raw);
  const at = doctype ? doctype.index + doctype[0].length : 0;
  return raw.slice(0, at) + tag + raw.slice(at);
}

/** 页面 getRange 单次读取的格子上限：A1:XFD1048576 这类请求直接拒绝，不进入引擎读取 */
const MAX_RANGE_CELLS = 200000;

/** 在宿主里把页面截图成 PNG dataURL：向页面要 DOM，再在禁用脚本的隐藏同源 iframe 里用 html2canvas 排版截图。
 *  只接受来源为这个页面 iframe 的回复；整个过程 10 秒超时，隐藏 iframe 无论成败都会移除。 */
export async function capturePageToPng(frame: HTMLIFrameElement): Promise<string> {
  const win = frame.contentWindow;
  if (!win) throw new Error(tt("overlay.noPage"));
  const cleanups: Array<() => void> = [];
  let holder: HTMLIFrameElement | null = null;
  let timer: number | null = null;
  const cleanup = () => {
    if (timer) window.clearTimeout(timer);
    timer = null;
    for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ignore */ } }
    try { holder?.remove(); } catch { /* ignore */ }
    holder = null;
  };

  const run = async (): Promise<string> => {
    const dom = await new Promise<any>((resolve, reject) => {
      const onMsg = (e: MessageEvent) => {
        if (e.source !== win) return;
        const d: any = e.data || {};
        if (d.type !== "sheetpi:capture-dom") return;
        if (!d.ok || typeof d.html !== "string" || !d.html) reject(new Error(String(d.error || tt("overlay.exportFailed"))));
        else resolve(d);
      };
      const off = () => window.removeEventListener("message", onMsg);
      cleanups.push(off);
      window.addEventListener("message", onMsg);
      try { win.postMessage({ type: "sheetpi:capture" }, "*"); } catch (e: any) { off(); reject(e); }
    });

    const rect = frame.getBoundingClientRect();
    const width = Math.max(1, Math.ceil(Math.max(Number(dom.width) || 0, rect.width || 0)));
    const height = Math.max(1, Math.ceil(Math.max(Number(dom.height) || 0, rect.height || 0)));
    const box = document.createElement("iframe");
    // 关键安全点：不启用脚本。即使页面 HTML 不可信，这里也只读取布局并截图。
    box.setAttribute("sandbox", "allow-same-origin");
    box.setAttribute("aria-hidden", "true");
    box.tabIndex = -1;
    box.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;border:0;visibility:hidden;pointer-events:none;`;
    box.srcdoc = String(dom.html);
    holder = box;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        box.onload = null;
        box.onerror = null;
        err ? reject(err) : resolve();
      };
      box.onload = () => done();
      box.onerror = () => done(new Error(tt("overlay.loadFailed")));
      cleanups.push(() => done(new Error(tt("overlay.screenshotCancelled"))));
      (document.body || document.documentElement).appendChild(box);
    });

    // 等两帧让布局稳定（字体/图片的异步载入由 html2canvas 自己等待）
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const doc = box.contentDocument;
    if (!doc?.body) throw new Error(tt("overlay.emptyContent"));
    try { await (doc as any).fonts?.ready; } catch { /* ignore */ }
    const { default: html2canvas } = await import("html2canvas");
    const canvas = await html2canvas(doc.body, {
      backgroundColor: String(dom.background || "#ffffff"),
      useCORS: true,
      scale: 1,
      logging: false,
      width,
      height,
      windowWidth: width,
      windowHeight: height,
    });
    return canvas.toDataURL("image/png");
  };

  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(tt("overlay.screenshotTimeout"))), 10000);
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    cleanup();
  }
}

export function PageOverlay({ page, pages, onSwitch, onClose, onDelete, getSelection, getRange, setRange }: {
  page: PageDoc; pages: PageDoc[]; onSwitch: (id: string | null) => void; onClose: () => void; onDelete: () => void;
  getSelection?: () => any; getRange?: (a1: string) => any; setRange?: (a1: string, values: any[][]) => any;
}) {
  const { t, tf } = useT();
  const frameRef = useRef<HTMLIFrameElement>(null);
  // 每次 srcdoc 重建（换页面 / 页面内容变）换一个新 token；注进页面脚本的和这里校验的必须是同一个
  const token = useMemo(() => (crypto.randomUUID?.() ?? String(Math.random())), [page.id, page.html]);

  // 页面（iframe sandbox）通过 postMessage 请求表格数据，只读；只接受当前页面 iframe 且 token 匹配的消息
  useEffect(() => {
    const onMsg = async (e: MessageEvent) => {
      const frameWin = frameRef.current?.contentWindow;
      if (!frameWin || e.source !== frameWin) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      if (d.token !== token) return;
      const reply = (payload: any) => {
        try { (e.source as WindowProxy | null)?.postMessage(payload, "*"); } catch { /* ignore */ }
      };
      if (d.type === "sheetpi:getSelection") {
        reply({ type: "sheetpi:selection", requestId: d.requestId, data: getSelection?.() ?? null });
      } else if (d.type === "sheetpi:getRange") {
        const range = String(d.range ?? "");
        const rg = parseA1Range(range);
        if (!rg) {
          // 整列/乱写这种解析不了的写法不能放过去：否则 A:A 这类能绕过下面的面积上限
          reply({ type: "sheetpi:range", requestId: d.requestId, ok: false, error: t("overlay.invalidRange") });
        } else if (rg.rows * rg.cols > MAX_RANGE_CELLS) {
          reply({ type: "sheetpi:range", requestId: d.requestId, ok: false, error: tf("overlay.rangeTooLarge", { n: MAX_RANGE_CELLS }) });
        } else {
          reply({ type: "sheetpi:range", requestId: d.requestId, data: getRange?.(range) ?? null });
        }
      } else if (d.type === "sheetpi:setRange") {
        const range = String(d.range ?? "");
        const values = Array.isArray(d.values) ? d.values : [];
        const rg = parseA1Range(range);
        let cells = 0;
        for (const row of values) cells += Array.isArray(row) ? row.length : 1;
        if (!range || !values.length) {
          reply({ type: "sheetpi:setRangeResult", requestId: d.requestId, ok: false, reason: t("overlay.emptyParam") });
        } else if (!rg || cells > MAX_RANGE_CELLS) {
          reply({ type: "sheetpi:setRangeResult", requestId: d.requestId, ok: false, reason: tf("overlay.writeRangeBad", { n: MAX_RANGE_CELLS }) });
        } else if (!(await appConfirm(tf("overlay.writeRequest", { sheet: range, rows: values.length })))) {
          reply({ type: "sheetpi:setRangeResult", requestId: d.requestId, ok: false, reason: t("overlay.userDeclined") });
        } else {
          const res = setRange?.(range, values);
          reply({ type: "sheetpi:setRangeResult", requestId: d.requestId, ok: !!res, res });
        }
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [getSelection, getRange, token]);

  const exportHtml = () => {
    const blob = new Blob([page.html], { type: "text/html;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(page.title || "page").replace(/[\\/:*?"<>|]/g, "-")}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  async function exportPng() {
    const frame = frameRef.current;
    if (!frame) return;
    try {
      const image = await capturePageToPng(frame);
      const a = document.createElement("a");
      a.href = image;
      a.download = `${page.title || t("overlay.pageWord")}.png`;
      a.click();
    } catch (e: any) {
      window.alert(e?.message || t("overlay.screenshotFailed"));
    }
  }


  return (
    <div className="page-overlay">
      <div className="page-head">
        <div className="page-tabs">
          <button className="page-tab" onClick={() => onSwitch(null)}>{t("overlay.sheetTab")}</button>
          {pages.map((p) => (
            <button key={p.id} className={"page-tab" + (p.id === page.id ? " on" : "")} data-page-id={p.id} onClick={() => onSwitch(p.id)}>{p.title}</button>
          ))}
        </div>
        <div className="page-actions">
          <button className="page-btn" onClick={exportHtml}><IconDownload size={13} stroke={1.8} /> {t("overlay.exportHtml")}</button>
          <button className="page-btn" onClick={() => void exportPng()}><IconDownload size={13} stroke={1.8} /> {t("overlay.exportPng")}</button>
          <button className="page-btn" onClick={onClose}><IconArrowLeft size={13} stroke={1.8} /> {t("overlay.backToSheet")}</button>
          <button className="page-btn danger" onClick={async () => {
            // Windows 测试②批：删除页面不可恢复，与其他删操作一致走应用内确认（appConfirm）
            if (!(await appConfirm(tf("overlay.deletePageConfirm", { name: page.title }), { danger: true }))) return;
            onDelete();
          }}><IconTrash size={13} stroke={1.8} /> {t("overlay.delete")}</button>
        </div>
      </div>
      {String(page.html ?? "").trim() ? (
        <iframe
          ref={frameRef}
          className="page-frame"
          title={page.title}
          sandbox="allow-scripts"
          srcDoc={withCaptureBridge(withTokenBridge(page.html, token))}
        />
      ) : (
        <div className="page-empty">{t("overlay.emptyPage")}</div>
      )}
    </div>
  );
}
