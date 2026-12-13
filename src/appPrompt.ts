/** 应用内统一输入弹窗（Windows 第二批 ③）。
 *
 * 背景：WebView2 根本不支持 window.prompt（调用直接返回 null，不弹任何界面），
 * ops 改名这类需要用户输入的流程在 Windows 桌面端会静默变成「取消」。
 * 与 appConfirm 同一套宿主模式（见 appConfirm.ts）：App.tsx 用 React 状态渲染弹窗并
 * resolve；调用点一律 `await appPrompt(...)`，所在函数改成 async。
 */

export type PromptOptions = {
  /** 弹窗标题；缺省不显示标题行 */
  title?: string;
  /** 输入框预填值（如改名时填旧名字，全选方便直接覆盖） */
  defaultValue?: string;
  /** 输入框占位文案 */
  placeholder?: string;
  /** 确认按钮文案；缺省用 common.confirm（「确认」） */
  okText?: string;
  /** 取消按钮文案；缺省用 common.cancel（「取消」） */
  cancelText?: string;
};

export type AppPromptRequest = {
  id: number;
  message: string;
  opts: PromptOptions;
  resolve: (value: string | null) => void;
};

type Host = (req: AppPromptRequest) => void;

let host: Host | null = null;
let seq = 0;

/** App 挂载时注册弹窗宿主；卸载时置 null。同一时刻只允许一个宿主（主窗口）。 */
export function setPromptHost(fn: Host | null): void {
  host = fn;
}

/** 统一输入入口：永远返回 Promise<string | null>，null = 用户取消；resolve 前流程挂起等待用户输入。 */
export function appPrompt(message: string, opts: PromptOptions = {}): Promise<string | null> {
  if (host) {
    return new Promise<string | null>((resolve) => host!({ id: ++seq, message, opts, resolve }));
  }
  // 没有宿主（App 尚未挂载 / 独立环境）：退回原生 prompt。支持的浏览器里它是同步的
  // string | null，包成 Promise；WebView2 上它本来就不弹窗直接返回 null——两种形态都归一
  // 到 Promise<string | null>，不会在桌面端静默挂起或拿到假值。
  try {
    if (typeof window !== "undefined" && typeof window.prompt === "function") {
      const r = window.prompt(message, opts.defaultValue ?? "");
      return Promise.resolve(r === null ? null : String(r));
    }
  } catch { /* ignore */ }
  return Promise.resolve(null);
}
