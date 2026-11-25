export function ChartTypeGlyph({ kind }: { kind: string; horizontal: boolean }) {
  const axis = <path d="M7 4V34H58" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />;
  if (kind === "bar") return (
    <svg viewBox="0 0 64 40">{axis}
      <rect x="14" y="23" width="7" height="11" rx="1" fill="#4472C4" />
      <rect x="25" y="14" width="7" height="20" rx="1" fill="#5B9BD5" />
      <rect x="36" y="19" width="7" height="15" rx="1" fill="#4472C4" />
      <rect x="47" y="9" width="7" height="25" rx="1" fill="#5B9BD5" />
    </svg>
  );
  if (kind === "line") return (
    <svg viewBox="0 0 64 40">{axis}
      <polyline points="11,26 22,18 33,22 44,10 54,14" fill="none" stroke="#4472C4" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="11" cy="26" r="2.2" fill="#4472C4" /><circle cx="22" cy="18" r="2.2" fill="#4472C4" />
      <circle cx="33" cy="22" r="2.2" fill="#4472C4" /><circle cx="44" cy="10" r="2.2" fill="#4472C4" />
      <circle cx="54" cy="14" r="2.2" fill="#4472C4" />
    </svg>
  );
  if (kind === "pie") return (
    <svg viewBox="0 0 64 40">
      <circle cx="32" cy="20" r="14" fill="#E5E7EB" />
      <path d="M32 20 L32 6 A14 14 0 0 1 44.1 27.9 Z" fill="#4472C4" />
      <path d="M32 20 L44.1 27.9 A14 14 0 0 1 19.9 27.9 Z" fill="#ED7D31" />
    </svg>
  );
  if (kind === "area") return (
    <svg viewBox="0 0 64 40">{axis}
      <path d="M11 26 L22 18 L33 22 L44 10 L54 14 L54 34 L11 34 Z" fill="#4472C4" opacity=".28" />
      <polyline points="11,26 22,18 33,22 44,10 54,14" fill="none" stroke="#4472C4" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  if (kind === "doughnut") return (
    <svg viewBox="0 0 64 40">
      <circle cx="32" cy="20" r="13" fill="none" stroke="#E5E7EB" strokeWidth="7" />
      <circle cx="32" cy="20" r="13" fill="none" stroke="#4472C4" strokeWidth="7" strokeDasharray="52 100" transform="rotate(-90 32 20)" />
      <circle cx="32" cy="20" r="13" fill="none" stroke="#ED7D31" strokeWidth="7" strokeDasharray="27 100" strokeDashoffset="-52" transform="rotate(-90 32 20)" />
    </svg>
  );
  if (kind === "heatmap") {
    const fills = ["#DCE6F7", "#8FB3E8", "#4472C4", "#EDD3BF", "#ED7D31", "#F4B183", "#A5A5A5", "#C9C9C9", "#7F7F7F"];
    return <svg viewBox="0 0 64 40">{fills.map((f, i) => <rect key={i} x={10 + (i % 3) * 15} y={4 + Math.floor(i / 3) * 11} width="13" height="9" rx="1.5" fill={f} />)}</svg>;
  }
  if (kind === "bubble") return (
    <svg viewBox="0 0 64 40">{axis}
      <circle cx="21" cy="22" r="7" fill="#4472C4" opacity=".72" />
      <circle cx="38" cy="13" r="5" fill="#ED7D31" opacity=".72" />
      <circle cx="50" cy="25" r="9" fill="#5B9BD5" opacity=".72" />
    </svg>
  );
  return (
    <svg viewBox="0 0 64 40">{axis}
      <rect x="13" y="23" width="7" height="11" rx="1" fill="#4472C4" />
      <rect x="23" y="16" width="7" height="18" rx="1" fill="#5B9BD5" />
      <rect x="33" y="21" width="7" height="13" rx="1" fill="#4472C4" />
      <polyline points="12,25 25,14 37,19 51,8" fill="none" stroke="#ED7D31" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="25" cy="14" r="2.2" fill="#ED7D31" /><circle cx="37" cy="19" r="2.2" fill="#ED7D31" /><circle cx="51" cy="8" r="2.2" fill="#ED7D31" />
    </svg>
  );
}

export function LegendPosGlyph({ pos }: { pos: string }) {
  const frame = <rect x="5" y="6" width="54" height="28" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" opacity=".55" />;
  const block = (x: number, y: number, w: number, h: number) =>
    <rect x={x} y={y} width={w} height={h} rx="1.5" fill="#1f2937" />;
  return (
    <svg viewBox="0 0 64 40" aria-hidden="true">
      {frame}
      {pos === "top" && block(16, 1, 32, 5)}
      {pos === "bottom" && block(16, 34, 32, 5)}
      {pos === "right" && block(54, 12, 7, 16)}
      {pos === "leftTop" && block(9, 9, 20, 6)}
      {pos === "rightTop" && block(35, 9, 20, 6)}
      {pos === "none" && <path d="M12 10 L52 34" stroke="#b42318" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}
