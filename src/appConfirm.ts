/** 应用内统一确认弹窗（Windows 测试 ⑨）。
 *
 * 背景：Tauri 的 dialog 插件会在 WebView 里把 window.confirm 替换成 async 函数
 * （`async (e) => "Ok" === await invoke("plugin:dialog|message", …)`），所有同步调用点
 * `if (!window.confirm(...))` 拿到的是 Promise（恒真值），等于自动点「确定」——
 * 覆盖外部修改文件这类数据丢失级场景完全不设防。
 *
 * 方案：仿 F15 closeGate 的自绘弹窗模式，提供一个返回 Promise<boolean> 的统一入口
 * appConfirm()，宿主（App.tsx）用 React 状态渲染弹窗并 resolve。调用点一律
 * `await appConfirm(...)`；调用链不是 async 的，把所在函数改成 async（事件回调/
 * onClick 都允许返回 Promise，返回值没有被使用）。
 */

export type ConfirmOptions = {
  /** 弹窗标题；缺省不显示标题行 */
  title?: string;
  /** 确认按钮文案；缺省用 common.confirm（「确认」） */
  okText?: string;
  /** 取消按钮文案；缺省用 common.cancel（「取消」） */
  cancelText?: string;
  /** 危险操作（覆盖/删除/丢弃）时确认按钮标红 */
  danger?: boolean;
};

export type AppConfirmRequest = {
  id: number;
  message: string;
  opts: ConfirmOptions;
  resolve: (ok: boolean) => void;
};

type Host = (req: AppConfirmRequest) => void;

let host: Host | null = null;
let seq = 0;

/** App 挂载时注册弹窗宿主；卸载时置 null。同一时刻只允许一个宿主（主窗口）。 */
export function setConfirmHost(fn: Host | null): void {
  host = fn;
}

/** 统一确认入口：永远返回 Promise<boolean>，resolve 前流程挂起等待用户选择。 */
export function appConfirm(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  if (host) {
    return new Promise<boolean>((resolve) => host!({ id: ++seq, message, opts, resolve }));
  }
  // 没有宿主（App 尚未挂载 / 独立环境）：退回原生 confirm。普通浏览器里它是同步
  // 布尔，包成 Promise；Tauri 里它是插件的 async 函数，await 其结果——两种形态
  // 都归一到 Promise<boolean>，不会再出现「Promise 恒真」的静默放行。
  try {
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      return Promise.resolve(!!window.confirm(message));
    }
  } catch { /* ignore */ }
  return Promise.resolve(false);
}
