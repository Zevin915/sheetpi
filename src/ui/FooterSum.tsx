import { t, tf, getLang } from "../i18n";
import { pickUnit } from "../money";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** 底部状态栏求和（注入 Univer footer，自动 元/万元/亿元）；onAutoSum 传入时旁边带一个「求和」写入按钮 */
export function FooterSum({ info, onAutoSum }: { info: { sum: number; count: number } | null; onAutoSum?: () => void }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [hostKind, setHostKind] = useState<"stat" | "zoom">("stat");
  const [nativeInfo, setNativeInfo] = useState<{ sum: number; count: number } | null>(null);
  const shown = info ?? nativeInfo;
  useEffect(() => {
    let timer: number | undefined;
    const locate = () => {
      const footer = document.querySelector('.univer-container footer') as HTMLElement | null;
      const sec = footer?.querySelector('section') as HTMLElement | null;
      if (!sec) return false;
      const spans = [...footer!.querySelectorAll('span')].filter((sp) =>
        sp.children.length === 0 && /^(求和|计数|平均值|平均|最大值|最小值|Sum|Count|Average|Avg|Max|Min)[:：]/.test(sp.textContent.trim()));
      const stat = spans[spans.length - 1];
      const statBox = stat?.closest('div') as HTMLElement | null;
      if (statBox) { setHostKind("stat"); setHost(statBox); return true; }
      // 单格选区原生统计不渲染：放进底栏右侧缩放区，保持“状态栏内”显示
      const zoom = sec.lastElementChild as HTMLElement | null;
      if (zoom) { setHostKind("zoom"); setHost(zoom); return true; }
      setHost(null);
      return false;
    };
    if (!locate()) {
      const retry = () => { if (!locate()) timer = window.setTimeout(retry, 500); };
      retry();
    }
    // 原生统计区会随选区出现/消失（首次 locate 时还没有），要持续重新定位，否则会一直挂在缩放区、原生“求和”也不会被隐藏
    const keep = window.setInterval(() => { locate(); }, 800);
    return () => { window.clearTimeout(timer); window.clearInterval(keep); };
  }, [host]);

  // 自己的计算超过上限（大选区）时不再整块遍历：Univer 原生 footer 已经算好求和，只把数字读出来套单位
  useEffect(() => {
    if (info) { setNativeInfo(null); return; }
    const read = () => {
      try {
        const footer = document.querySelector('.univer-container footer');
        const spans = [...(footer?.querySelectorAll('span') ?? [])];
        const sum = [...spans].reverse().find((sp) =>
          sp.children.length === 0 && /^(求和|Sum)[:：]/.test(sp.textContent.trim()));
        if (!sum) { setNativeInfo(null); return; }
        const raw = String(sum.textContent).replace(/^[^:：]*[:：]/, '').trim();
        const pct = /%\s*$/.test(raw);
        const n = Number(raw.replace(/[,\s¥￥$€£]/g, '').replace(/%$/, '')) / (pct ? 100 : 1);
        setNativeInfo(Number.isFinite(n) ? (prev) => (prev && prev.sum === n ? prev : { sum: n, count: 0 }) : null);
      } catch { setNativeInfo(null); }
    };
    read();
    const t = window.setInterval(read, 800);
    return () => window.clearInterval(t);
  }, [info]);

  // 原生统计区存在时只隐藏它自己的“求和: xxx”，保留计数/平均等其他原生统计
  useEffect(() => {
    if (!host || !shown || hostKind !== "stat") return;
    const hide = () => {
      // Univer 会重建 footer 内的 span；不能只查缓存的 host，要查当前 footer
      const footer = document.querySelector('.univer-container footer');
      [...(footer?.querySelectorAll('span') ?? [])].forEach((sp) => {
        if (sp.children.length === 0 && /^(求和|Sum)[:：]/.test(sp.textContent.trim())) {
          sp.style.display = 'none';
          sp.setAttribute('data-sheetpi-sum', '1');
        }
      });
    };
    hide();
    const t = window.setInterval(hide, 700);
    const mo = new MutationObserver(hide);
    try { mo.observe(host, { childList: true, subtree: true, characterData: true }); } catch { /* ignore */ }
    return () => {
      window.clearInterval(t);
      mo.disconnect();
      [...(document.querySelectorAll('.univer-container footer span[data-sheetpi-sum="1"]'))].forEach((sp) => {
        (sp as HTMLElement).style.display = '';
        sp.removeAttribute('data-sheetpi-sum');
      });
    };
  }, [host, shown, hostKind]);

  if (!shown) return null;
  // 单位与倍数同源（中文 元/万/亿，英文 K/M/B）；见 money.ts
  const unit = pickUnit(shown.sum);
  const scaled = shown.sum / unit.div;
  const text = `${scaled.toLocaleString(getLang(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${unit.suffix ? ` ${unit.suffix}` : ""}`;
  const title = info && info.count > 0
    ? tf("footer.selectedSum", { n: info.count, total: info.sum.toLocaleString(getLang(), { maximumFractionDigits: 2 }) })
    : undefined;
  const pill = (
    <>
      <div className={"footer-sum" + (hostKind === "zoom" ? " in-zoom" : "")} title={title}>
        Σ {text}
      </div>
      {onAutoSum && (
        <button className="footer-sum-btn" title={t("footer.autoSumTitle")} onClick={onAutoSum}>
          {t("footer.autoSum")}
        </button>
      )}
    </>
  );
  if (!host) return null;
  return createPortal(pill, host);
}
