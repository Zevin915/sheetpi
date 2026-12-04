import { useEffect, useRef } from "react";
import { IconArrowLeft, IconTrash, IconDownload } from "@tabler/icons-react";
import type { PageDoc } from "./pages";
import { useT, t as tt } from "./i18n";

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
  useT();
  const raw = String(html || "");
  if (raw.includes("</head>")) return raw.replace("</head>", CAPTURE_BRIDGE + "</head>");
  return CAPTURE_BRIDGE + raw;
}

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

  // 页面（iframe sandbox）通过 postMessage 请求表格数据，只读；只接受当前页面 iframe 的消息
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const frameWin = frameRef.current?.contentWindow;
      if (!frameWin || e.source !== frameWin) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      const reply = (payload: any) => {
        try { (e.source as WindowProxy | null)?.postMessage(payload, "*"); } catch { /* ignore */ }
      };
      if (d.type === "sheetpi:getSelection") {
        reply({ type: "sheetpi:selection", requestId: d.requestId, data: getSelection?.() ?? null });
      } else if (d.type === "sheetpi:getRange") {
        reply({ type: "sheetpi:range", requestId: d.requestId, data: getRange?.(String(d.range ?? "")) ?? null });
      } else if (d.type === "sheetpi:setRange") {
        const range = String(d.range ?? "");
        const values = Array.isArray(d.values) ? d.values : [];
        if (!range || !values.length) {
          reply({ type: "sheetpi:setRangeResult", requestId: d.requestId, ok: false, reason: t("overlay.emptyParam") });
        } else if (!window.confirm(tf("overlay.writeRequest", { sheet: range, rows: values.length }))) {
          reply({ type: "sheetpi:setRangeResult", requestId: d.requestId, ok: false, reason: t("overlay.userDeclined") });
        } else {
          const res = setRange?.(range, values);
          reply({ type: "sheetpi:setRangeResult", requestId: d.requestId, ok: !!res, res });
        }
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [getSelection, getRange]);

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
      a.download = `${page.title || "页面"}.png`;
      a.click();
    } catch (e: any) {
      window.alert(e?.message || t("overlay.screenshotFailed"));
    }
  }


  return (
    <div className="page-overlay">
      <div className="page-head">
        <div className="page-tabs">
          <button className="page-tab" onClick={() => onSwitch(null)}>表格</button>
          {pages.map((p) => (
            <button key={p.id} className={"page-tab" + (p.id === page.id ? " on" : "")} data-page-id={p.id} onClick={() => onSwitch(p.id)}>{p.title}</button>
          ))}
        </div>
        <div className="page-actions">
          <button className="page-btn" onClick={exportHtml}><IconDownload size={13} stroke={1.8} /> 导出 HTML</button>
          <button className="page-btn" onClick={() => void exportPng()}><IconDownload size={13} stroke={1.8} /> 导出 PNG</button>
          <button className="page-btn" onClick={onClose}><IconArrowLeft size={13} stroke={1.8} /> 返回表格</button>
          <button className="page-btn danger" onClick={onDelete}><IconTrash size={13} stroke={1.8} /> 删除</button>
        </div>
      </div>
      {String(page.html ?? "").trim() ? (
        <iframe
          ref={frameRef}
          className="page-frame"
          title={page.title}
          sandbox="allow-scripts"
          srcDoc={withCaptureBridge(page.html)}
        />
      ) : (
        <div className="page-empty">页面内容为空。让助手生成一个页面，或在上方“导出 HTML”里替换内容。</div>
      )}
    </div>
  );
}
