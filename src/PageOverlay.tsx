import { useEffect, useRef } from "react";
import { IconArrowLeft, IconTrash, IconDownload } from "@tabler/icons-react";
import html2canvasSource from "html2canvas/dist/html2canvas.min.js?raw";
import type { PageDoc } from "./pages";

/** 给页面注入截图桥：宿主 postMessage(sheetx:capture) → 页面回传第一张 canvas/img */
function withCaptureBridge(html: string): string {
  const bridge = `<script>(function(){window.addEventListener('message',function(e){var d=e.data||{};if(d.type!=='sheetx:capture')return;function done(ok,image,error,note){if(e.source)e.source.postMessage({type:'sheetx:capture-result',ok:ok,image:image,error:error,note:note||''},'*');}function fallback(err){try{var cs=[].slice.call(document.querySelectorAll('canvas'));var ims=[].slice.call(document.querySelectorAll('img'));var t=cs[0]||ims[0];if(!t)return done(false,null,(err&&err.message)||'页面里没有可截取的内容',(err&&err.message)||'');var data=t.tagName==='CANVAS'?t.toDataURL('image/png'):t.src;done(true,data,null,(err&&err.message)||'');}catch(e2){done(false,null,String((e2&&e2.message)||e2),'');}}try{if(window.html2canvas){var bg=getComputedStyle(document.body).backgroundColor;if(!bg||bg==='rgba(0, 0, 0, 0)')bg='#ffffff';window.html2canvas(document.body,{backgroundColor:bg,scale:1,useCORS:true,logging:false}).then(function(c){done(true,c.toDataURL('image/png'));}).catch(function(err){fallback(err);});}else{fallback(new Error('html2canvas 未加载'));}}catch(err){fallback(err);}});})();<\/script>`;
  const inject = `<script>${html2canvasSource}</script>` + bridge;
  const raw = String(html || "");
  if (raw.includes("</head>")) return raw.replace("</head>", inject + "</head>");
  return inject + raw;
}

export function PageOverlay({ page, pages, onSwitch, onClose, onDelete, getSelection, getRange, setRange }: {
  page: PageDoc; pages: PageDoc[]; onSwitch: (id: string | null) => void; onClose: () => void; onDelete: () => void;
  getSelection?: () => any; getRange?: (a1: string) => any; setRange?: (a1: string, values: any[][]) => any;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);

  // 页面（iframe sandbox）通过 postMessage 请求表格数据，只读
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data;
      if (!d || typeof d !== "object") return;
      const reply = (payload: any) => {
        try { (e.source as WindowProxy | null)?.postMessage(payload, "*"); } catch { /* ignore */ }
      };
      if (d.type === "sheetx:getSelection") {
        reply({ type: "sheetx:selection", requestId: d.requestId, data: getSelection?.() ?? null });
      } else if (d.type === "sheetx:getRange") {
        reply({ type: "sheetx:range", requestId: d.requestId, data: getRange?.(String(d.range ?? "")) ?? null });
      } else if (d.type === "sheetx:setRange") {
        const range = String(d.range ?? "");
        const values = Array.isArray(d.values) ? d.values : [];
        if (!range || !values.length) {
          reply({ type: "sheetx:setRangeResult", requestId: d.requestId, ok: false, reason: "参数为空" });
        } else if (!window.confirm(`页面请求写入表格 ${range}（${values.length} 行）。允许吗？`)) {
          reply({ type: "sheetx:setRangeResult", requestId: d.requestId, ok: false, reason: "用户拒绝" });
        } else {
          const res = setRange?.(range, values);
          reply({ type: "sheetx:setRangeResult", requestId: d.requestId, ok: !!res, res });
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

  function exportPng() {
    const win = frameRef.current?.contentWindow;
    if (!win) return;
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMsg);
      window.alert("页面截图超时（页面没有响应）");
    }, 10000);
    const onMsg = (e: MessageEvent) => {
      const d: any = e.data || {};
      if (d.type !== "sheetx:capture-result") return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMsg);
      if (!d.ok || !d.image) { window.alert(d.error || "页面里没有可导出的 canvas 或图片"); return; }
      const a = document.createElement("a");
      a.href = String(d.image);
      a.download = `${page.title || "页面"}.png`;
      a.click();
    };
    window.addEventListener("message", onMsg);
    win.postMessage({ type: "sheetx:capture" }, "*");
  }


  return (
    <div className="page-overlay">
      <div className="page-head">
        <div className="page-tabs">
          <button className="page-tab" onClick={() => onSwitch(null)}>表格</button>
          {pages.map((p) => (
            <button key={p.id} className={"page-tab" + (p.id === page.id ? " on" : "")} onClick={() => onSwitch(p.id)}>{p.title}</button>
          ))}
        </div>
        <div className="page-actions">
          <button className="page-btn" onClick={exportHtml}><IconDownload size={13} stroke={1.8} /> 导出 HTML</button>
          <button className="page-btn" onClick={exportPng}><IconDownload size={13} stroke={1.8} /> 导出 PNG</button>
          <button className="page-btn" onClick={onClose}><IconArrowLeft size={13} stroke={1.8} /> 返回表格</button>
          <button className="page-btn danger" onClick={onDelete}><IconTrash size={13} stroke={1.8} /> 删除</button>
        </div>
      </div>
      {String(page.html ?? "").trim() ? (
        <iframe
          ref={frameRef}
          className="page-frame"
          title={page.title}
          sandbox="allow-scripts allow-same-origin"
          srcDoc={withCaptureBridge(page.html)}
        />
      ) : (
        <div className="page-empty">页面内容为空。让助手生成一个页面，或在上方“导出 HTML”里替换内容。</div>
      )}
    </div>
  );
}
