import { useEffect, useRef } from "react";
import { IconArrowLeft, IconTrash, IconDownload } from "@tabler/icons-react";
import type { PageDoc } from "./pages";

export function PageOverlay({ page, pages, onSwitch, onClose, onDelete, getSelection, getRange }: {
  page: PageDoc; pages: PageDoc[]; onSwitch: (id: string | null) => void; onClose: () => void; onDelete: () => void;
  getSelection?: () => any; getRange?: (a1: string) => any;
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
          srcDoc={page.html}
        />
      ) : (
        <div className="page-empty">页面内容为空。让助手生成一个页面，或在上方“导出 HTML”里替换内容。</div>
      )}
    </div>
  );
}
