import { useEffect, useRef } from "react";
import { chartOption, echarts, type ChartModel } from "./chartView";
import { useT } from "./i18n";

export function ChartPreview({ model }: { model: ChartModel | null }) {
  const { t } = useT();
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<any>(null);
  useEffect(() => {
    if (!ref.current) return;
    inst.current = echarts.init(ref.current, undefined, { renderer: "canvas" });
    return () => { inst.current?.dispose(); inst.current = null; };
  }, []);
  useEffect(() => {
    const dark = document.documentElement.dataset.theme === "dark";
    inst.current?.setOption(model ? chartOption(model, dark) : { title: { show: false } }, true);
    inst.current?.resize();
  }, [model]);
  return (
    <div className="chart-preview-box">
      <div ref={ref} className="chart-preview-canvas" />
      {!model && <div className="chart-preview-empty">{t("chart.previewEmpty")}</div>}
    </div>
  );
}
