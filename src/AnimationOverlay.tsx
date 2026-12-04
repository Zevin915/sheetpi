import { useEffect, useRef, useState } from "react";
import { IconPlayerPlay, IconPlayerPause, IconTrash } from "@tabler/icons-react";
import { getAPI } from "./univer";
import type { AnimSpec } from "./animations";
import { useT, t as tr } from "./i18n";

const HEADER_W = 50;
const HEADER_H = 24;

function prefix(sheet: any, kind: "row" | "col", count: number): number {
  let n = 0;
  for (let i = 0; i < count; i++) {
    try {
      n += kind === "row" ? Number(sheet.getRowHeight(i) ?? 24) : Number(sheet.getColumnWidth(i) ?? 88);
    } catch {
      n += kind === "row" ? 24 : 88;
    }
  }
  return n;
}

function drawSine(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, p: any) {
  const A = Number(p.A ?? 1), omega = Number(p.omega ?? 2), speed = Number(p.speed ?? 1);
  const cx = w / 2, cy = h / 2;
  const amp = Math.min(h / 2 - 20, 80) * A;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#e5e7eb";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(w, cy); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(cx, 10); ctx.lineTo(cx, h - 10); ctx.stroke();
  ctx.strokeStyle = "#2563eb";
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = 0; x <= w; x += 2) {
    const u = (x - cx) / 60;
    const y = cy - amp * Math.sin(omega * u + t * speed);
    if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function drawEllipse(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, p: any) {
  const a = Number(p.a ?? 1.6), b = Number(p.b ?? 1), rotate = p.rotate !== false;
  const cx = w / 2, cy = h / 2;
  const A = Math.min(w, h) / 3 * a, B = Math.min(w, h) / 3 * b;
  const ang = rotate ? t * 0.01 : 0;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#94a3b8"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.ellipse(cx, cy, Math.abs(A), Math.abs(B), ang, 0, Math.PI * 2); ctx.stroke();
  const px = cx + A * Math.cos(ang * 2 + t * 0.03);
  const py = cy + B * Math.sin(ang * 2 + t * 0.03);
  ctx.fillStyle = "#2563eb";
  ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#0f172a"; ctx.font = "12px sans-serif";
  ctx.fillText(tr("anim.ellipse"), 10, h - 12);
}

function drawOrbit(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, p: any) {
  const bodies = Array.isArray(p.bodies) && p.bodies.length
    ? p.bodies
    : [{ r: 1.5, speed: 1 }, { r: 3, speed: 0.6 }, { r: 4.5, speed: 0.4 }];
  const cx = w / 2, cy = h / 2;
  const scale = Math.min(w, h) / 12;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#0b1220"; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#fbbf24";
  ctx.beginPath(); ctx.arc(cx, cy, 8, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(148,163,184,.35)"; ctx.lineWidth = 1;
  for (const b of bodies) {
    const r = Number(b.r ?? 3) * scale;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  }
  const colors = ["#93c5fd", "#fca5a5", "#86efac", "#c4b5fd"];
  bodies.forEach((b: any, i: number) => {
    const r = Number(b.r ?? 3) * scale;
    const a = t * 0.02 * Number(b.speed ?? 1) + i;
    const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
    ctx.fillStyle = colors[i % colors.length];
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
  });
}

function AnimBox({ spec, left, top, onDelete }: { spec: AnimSpec; left: number; top: number; onDelete: (id: string) => void }) {
  const { t } = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(true);
  const playingRef = useRef(playing);
  playingRef.current = playing;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = spec.anchor.width, h = spec.anchor.height;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let t = 0;
    let raf = 0;
    const draw = () => {
      if (playingRef.current) t += 1;
      if (spec.kind === "sine") drawSine(ctx, w, h, t / 30, spec.params);
      else if (spec.kind === "ellipse") drawEllipse(ctx, w, h, t / 20, spec.params);
      else drawOrbit(ctx, w, h, t / 20, spec.params);
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [spec]);

  return (
    <div className="anim-box" style={{ left, top, width: spec.anchor.width, height: spec.anchor.height + 30 }}>
      <div className="anim-head">
        <span className="anim-title">{spec.title}</span>
        <div className="anim-actions">
          <button className="anim-btn" title={playing ? t("anim.pause") : t("anim.play")} onClick={() => setPlaying((v) => !v)}>
            {playing ? <IconPlayerPause size={13} stroke={1.8} /> : <IconPlayerPlay size={13} stroke={1.8} />}
          </button>
          <button className="anim-btn" title={t("anim.delete")} onClick={() => onDelete(spec.id)}>
            <IconTrash size={13} stroke={1.8} />
          </button>
        </div>
      </div>
      <canvas ref={canvasRef} />
    </div>
  );
}

export function AnimationOverlay({ animations, version, onDelete }: { animations: AnimSpec[]; version: number; onDelete: (id: string) => void }) {
  useT();                       // 订阅语言变化（本组件只通过子组件的 tr 渲染文字）
  let sheet: any = null;
  try { sheet = getAPI().getActiveWorkbook()?.getActiveSheet?.(); } catch { /* ignore */ }
  return (
    <div className="anim-overlay" key={version}>
      {animations.map((spec) => {
        const left = HEADER_W + prefix(sheet, "col", spec.anchor.col);
        const top = HEADER_H + prefix(sheet, "row", spec.anchor.row);
        return <AnimBox key={spec.id} spec={spec} left={left} top={top} onDelete={onDelete} />;
      })}
    </div>
  );
}
