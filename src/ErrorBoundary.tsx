import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from "react";
import { t } from "./i18n";

interface Props { children: ReactNode }
interface State { hasError: boolean }

/** 渲染层兜底错误边界：任何未被捕获的界面异常都落在这里，给出可操作的「重新加载」，而不是整页白屏 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("[SheetPi] 界面渲染异常：", error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    const wrap: CSSProperties = {
      minHeight: "100vh",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: 16,
      padding: 32,
      textAlign: "center",
      boxSizing: "border-box",
    };
    return (
      <div style={wrap}>
        <h1 style={{ fontSize: 20, margin: 0 }}>{t("error.title")}</h1>
        <p style={{ maxWidth: 480, lineHeight: 1.6, margin: 0 }}>{t("error.body")}</p>
        <button
          onClick={() => window.location.reload()}
          style={{ padding: "8px 28px", cursor: "pointer" }}
        >{t("error.reload")}</button>
      </div>
    );
  }
}
