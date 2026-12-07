import { useState, type ReactNode } from "react";
import { useT } from "./i18n";

/** 轻量 Markdown 渲染：标题/粗体/斜体/行内代码/代码块/列表/链接/表格/分隔线。
 *  不引入额外依赖；表格与代码块带复制按钮。 */

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

export function CopyBtn({ text, label }: { text: string; label?: string }) {
  const { t } = useT();
  const [done, setDone] = useState(false);
  return (
    <button
      className="md-copy"
      onClick={async (e) => {
        e.stopPropagation();
        const ok = await copyText(text);
        if (ok) {
          setDone(true);
          window.setTimeout(() => setDone(false), 1200);
        }
      }}
      title={t("md.copyToClipboard")}
    >{done ? t("md.copied") : (label ?? t("md.copy"))}</button>
  );
}

function renderInline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  const patterns: { re: RegExp; render: (m: RegExpMatchArray, k: string) => ReactNode }[] = [
    { re: /\*\*([^*]+)\*\*/, render: (m, k) => <strong key={k}>{m[1]}</strong> },
    { re: /`([^`]+)`/, render: (m, k) => <code key={k}>{m[1]}</code> },
    { re: /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/, render: (m, k) => <a key={k} href={m[2]} target="_blank" rel="noreferrer">{m[1]}</a> },
    { re: /\*([^*]+)\*/, render: (m, k) => <em key={k}>{m[1]}</em> },
  ];
  while (rest) {
    let best: { idx: number; len: number; node: ReactNode } | null = null;
    for (const p of patterns) {
      const m = rest.match(p.re);
      if (m && m.index !== undefined && (!best || m.index < best.idx)) {
        best = { idx: m.index, len: m[0].length, node: p.render(m, `${key}-${n++}`) };
      }
    }
    if (!best) { out.push(rest); break; }
    if (best.idx > 0) out.push(rest.slice(0, best.idx));
    out.push(best.node);
    rest = rest.slice(best.idx + best.len);
  }
  return out;
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((s) => s.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes("-");
}

export function Markdown({ text }: { text: string }) {
  const { t } = useT();
  const lines = String(text ?? "").split("\n");
  const nodes: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    const start = i;

    // 代码块
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) { buf.push(lines[i]); i++; }
      i++;
      const code = buf.join("\n");
      nodes.push(
        <div className="md-code" key={`k${key++}`}>
          <div className="md-code-bar"><span>{lang || "code"}</span><CopyBtn text={code} /></div>
          <pre>{code}</pre>
        </div>,
      );
      continue;
    }

    // 表格
    if (line.trim().startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const head = tableCells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) { rows.push(tableCells(lines[i])); i++; }
      const tsv = [head, ...rows].map((r) => r.map((c) => String(c).replace(/\t/g, " ")).join("\t")).join("\n");
      nodes.push(
        <div className="md-table" key={`k${key++}`}>
          <div className="md-table-bar"><CopyBtn text={tsv} label={t("md.copyTable")} /></div>
          <div className="md-table-scroll">
            <table>
              <thead><tr>{head.map((h, hi) => <th key={hi}>{renderInline(h, `h${hi}`)}</th>)}</tr></thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri}>{row.map((c, ci) => <td key={ci}>{renderInline(c, `c${ri}-${ci}`)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>,
      );
      continue;
    }

    // 标题
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const content = renderInline(h[2], `t${key}`);
      if (level <= 2) nodes.push(<h3 key={`k${key++}`}>{content}</h3>);
      else nodes.push(<h4 key={`k${key++}`}>{content}</h4>);
      i++;
      continue;
    }

    // 分隔线
    if (/^\s*---+\s*$/.test(line)) {
      nodes.push(<hr key={`k${key++}`} />);
      i++;
      continue;
    }

    // 无序列表
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      nodes.push(<ul key={`k${key++}`}>{items.map((it, ii) => <li key={ii}>{renderInline(it, `li${ii}`)}</li>)}</ul>);
      continue;
    }

    // 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      nodes.push(<ol key={`k${key++}`}>{items.map((it, ii) => <li key={ii}>{renderInline(it, `oli${ii}`)}</li>)}</ol>);
      continue;
    }

    // 空行
    if (!line.trim()) { i++; continue; }

    // 段落：连续非特殊行
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) break;
      const special = l.trim().startsWith("```") || l.trim().startsWith("|") || /^(#{1,4})\s+/.test(l) || /^\s*[-*]\s+/.test(l) || /^\s*\d+\.\s+/.test(l) || /^\s*---+\s*$/.test(l);
      // 一行都没读到时不能跳出：以 | 开头、下一行却不是分隔行的行会落到这里（流式输出时表头先到、分隔行还没到
      // 就是这个状态）。原地跳出会让外层循环反复拿到同一行、每转一圈加一个空段落，直到页面进程被结束。
      if (special && para.length) break;
      para.push(l);
      i++;
    }
    nodes.push(
      <p key={`k${key++}`}>
        {para.map((l, li) => (
          <span key={li}>{renderInline(l, `p${li}`)}{li < para.length - 1 ? <br /> : null}</span>
        ))}
      </p>,
    );

    // 兜底：每一轮都必须前进，任何分支漏了前进也不能让外层循环原地打转
    if (i === start) {
      nodes.push(<p key={`k${key++}`}>{renderInline(line, `x${key}`)}</p>);
      i++;
    }
  }

  return <div className="md">{nodes}</div>;
}
