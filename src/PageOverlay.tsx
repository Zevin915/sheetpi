import { IconArrowLeft, IconTrash } from "@tabler/icons-react";
import type { PageDoc } from "./pages";

export function PageOverlay({ page, pages, onSwitch, onClose, onDelete }: { page: PageDoc; pages: PageDoc[]; onSwitch: (id: string | null) => void; onClose: () => void; onDelete: () => void }) {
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
          <button className="page-btn" onClick={onClose}><IconArrowLeft size={13} stroke={1.8} /> 返回表格</button>
          <button className="page-btn danger" onClick={onDelete}><IconTrash size={13} stroke={1.8} /> 删除</button>
        </div>
      </div>
      <iframe
        className="page-frame"
        title={page.title}
        sandbox="allow-scripts"
        srcDoc={page.html}
      />
    </div>
  );
}
