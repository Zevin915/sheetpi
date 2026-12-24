export interface GateWatchdogOpts {
  /** 探测卡/弹窗是否已渲染进 DOM（每次轮询调用；document 不可用或查不到时返回 false） */
  isRendered: () => boolean;
  /** neverRenderedMs 内**从未**渲染：判定「卡/弹窗没弹出来」，不再无限等待（round 13 挂死治理） */
  onNeverRendered: () => void;
  /** 已渲染但用户长期未响应（默认 10 分钟）：如实超时，不再永远等 */
  onUserWaitTimeout: () => void;
  /** 从创建到判「未渲染」的宽限（默认 45_000；测试可调小） */
  neverRenderedMs?: number;
  /** 渲染后等用户的上限（默认 600_000；测试可调小） */
  renderedCapMs?: number;
  /** 轮询间隔（默认 500ms；测试可调小） */
  pollMs?: number;
}

/**
 * 确认/门卡挂死看门狗（round 13，polish e2e 严重观察的共享修法）：
 * 「保护这张表」等确认卡曾出现 14 分钟无卡无回执无错的静默挂死（与 round 5 close-workbook 同签名）。
 * 区分两种超时：(a) 卡已渲染 → 等用户（宽限 10 分钟后如实超时）；(b) 45 秒内从未渲染 → 判定
 * 「卡没弹出来」如实超时。返回取消函数——卡被正常应答/作废时调用方必须取消，避免误触发。
 * 纯实现（不依赖 React/DOM 类型），isRendered 由调用方注入各自的 DOM 探测。
 */
export function gateWatchdog(opts: GateWatchdogOpts): () => void {
  const neverMs = opts.neverRenderedMs ?? 45_000;
  const capMs = opts.renderedCapMs ?? 600_000;
  const pollMs = opts.pollMs ?? 500;
  const start = Date.now();
  let renderedAt: number | null = null;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    if (renderedAt === null) {
      if (opts.isRendered()) { renderedAt = Date.now(); return; }
      if (Date.now() - start >= neverMs) {
        stopped = true;
        clearInterval(timer);
        opts.onNeverRendered();
      }
      return;
    }
    if (Date.now() - renderedAt >= capMs) {
      stopped = true;
      clearInterval(timer);
      opts.onUserWaitTimeout();
    }
  }, pollMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** appConfirm 弹窗的 DOM 标记（App.tsx 的 confirmGate 遮罩上带 data-app-confirm="1"） */
const APP_CONFIRM_SELECTOR = '[data-app-confirm="1"]';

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

/** 统一确认入口：永远返回 Promise<boolean>，resolve 前流程挂起等待用户选择。
 *  round 13：挂 gateWatchdog——45s 内弹窗从未渲染 ⇒ 如实取消（不再无限挂死）；
 *  渲染后 10 分钟无响应 ⇒ 如实取消（等用户的宽限上限）。 */
export function appConfirm(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  if (host) {
    return new Promise<boolean>((resolve) => {
      let done = false;
      let cancelWatch: (() => void) | null = null;
      const settle = (ok: boolean) => {
        if (done) return;
        done = true;
        cancelWatch?.();
        resolve(ok);
      };
      host!({ id: ++seq, message, opts, resolve: settle });
      cancelWatch = gateWatchdog({
        isRendered: () => {
          try { return typeof document !== "undefined" && !!document.querySelector(APP_CONFIRM_SELECTOR); } catch { return false; }
        },
        onNeverRendered: () => settle(false),
        onUserWaitTimeout: () => settle(false),
      });
    });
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
