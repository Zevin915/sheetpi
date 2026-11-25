export function HelpVisual({ kind }: { kind: string }) {
  if (kind === "pivot" || kind === "table") {
    return (
      <div className="help-visual hv-table">
        <div className="hv-table-row hv-head"><span>部门</span><span>一月</span><span>二月</span></div>
        <div className="hv-table-row"><span>A</span><span className="num">1,200</span><span className="num">980</span></div>
        <div className="hv-table-row"><span>B</span><span className="num">760</span><span className="num">1,050</span></div>
        <div className="hv-caption">{kind === "pivot" ? "行 × 列分组，值自动汇总" : "首行表头，下面逐行数据"}</div>
      </div>
    );
  }
  if (kind === "chart") {
    return (
      <div className="help-visual hv-chart">
        <svg viewBox="0 0 220 110" aria-hidden="true">
          <line x1="16" y1="94" x2="210" y2="94" />
          <rect x="34" y="58" width="22" height="36" rx="3" />
          <rect x="72" y="36" width="22" height="58" rx="3" />
          <rect x="110" y="48" width="22" height="46" rx="3" />
          <rect x="148" y="22" width="22" height="72" rx="3" />
          <polyline points="45,55 83,33 121,45 159,19" />
        </svg>
        <div className="hv-caption">柱状 / 折线 / 组合图都来自选区数据</div>
      </div>
    );
  }
  if (kind === "format") {
    return (
      <div className="help-visual hv-format">
        <span className="hv-chip strong">B</span><span className="hv-chip italic">I</span><span className="hv-chip underline">U</span>
        <span className="hv-swatch" style={{ background: "#1f2937" }} /><span className="hv-swatch" style={{ background: "#2f6bff" }} /><span className="hv-swatch" style={{ background: "#f59e0b" }} />
        <div className="hv-caption">加粗、斜体、颜色、对齐、边框、数字格式</div>
      </div>
    );
  }
  if (kind === "merge") {
    return (
      <div className="help-visual hv-grid">
        <div className="hv-merge-box">合并区域</div><div className="hv-grid-side">普通单元格</div>
        <div className="hv-caption">合并只保留左上角内容；拆分恢复普通单元格</div>
      </div>
    );
  }
  if (kind === "grid") {
    return (
      <div className="help-visual hv-gridline">
        <div className="hv-lines"><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
        <div className="hv-caption">网格线是视图辅助线，不是边框</div>
      </div>
    );
  }
  if (kind === "split") {
    return (
      <div className="help-visual hv-split">
        <div className="hv-mini"><b>减免本金</b><span /><span /></div>
        <div className="hv-mini"><b>逾期本金</b><span /><span /></div>
        <div className="hv-mini"><b>剩余本金</b><span /><span /></div>
        <div className="hv-caption">一个值字段一张汇总表</div>
      </div>
    );
  }
  if (kind === "keys") {
    return (
      <div className="help-visual hv-keys">
        <kbd>⌘</kbd><kbd>S</kbd><span>保存</span><kbd>⌘</kbd><kbd>O</kbd><span>打开</span><kbd>⌘</kbd><kbd>Enter</kbd><span>填满选区</span>
        <div className="hv-caption">Mac 用 ⌘，Windows 用 Ctrl</div>
      </div>
    );
  }
  if (kind === "sql") {
    return (
      <div className="help-visual hv-sql">
        <code>SELECT 部门, SUM(金额)<br />FROM data<br />GROUP BY 部门</code>
        <div className="hv-caption">表名固定为 data；字段可用原列名或 c0/c1</div>
      </div>
    );
  }
  if (kind === "native") {
    return (
      <div className="help-visual hv-native">
        <span className="hv-chip strong">Rust</span><span className="hv-arrow">→</span><span className="hv-chip">DuckDB</span><span className="hv-arrow">→</span><span className="hv-chip">只读分页</span>
        <div className="hv-caption">数据不进入 WebView，适合超大文件</div>
      </div>
    );
  }
  return null;
}
