/** AI 提供方（DeepSeek 云端 / OpenAI 兼容本地服务）。
 *
 * 两者共用 OpenAI Chat Completions 协议；差异集中在：
 *  - URL：本地通常以 /v1 结尾，DeepSeek 默认 https://api.deepseek.com；
 *  - Key：本地可空；
 *  - 服务端工具：deepseek_web_search / deepseek_read_url 只有 DeepSeek 支持；
 *  - 视觉：本地要显式带 mmproj，未开启时不能给模型塞图片工具。
 */
export type AiProviderKind = "deepseek" | "zhipu" | "openai";

export interface AiProviderConfig {
  kind: AiProviderKind;
  /** 服务根地址：https://api.deepseek.com 或 http://127.0.0.1:9931/v1 */
  baseUrl: string;
  /** 本地可空 */
  apiKey: string;
  model: string;
  /** 是否带视觉（本地取决于 mmproj；关闭后不向模型提供截图/看图工具） */
  vision: boolean;
  /** DeepSeek 服务端的联网搜索 / 读链接（本地不支持） */
  serverWebSearch: boolean;
}

export const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
export const ZHIPU_BASE_URL = "https://open.bigmodel.cn/api/paas/v4";
export const DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:9931/v1";

/** 把用户填的根地址规范成 chat/completions 地址。
 *  接受带 /v1、/v4 和不带版本号的写法；DeepSeek 也接受 /v1/chat/completions。 */
export function chatCompletionsUrl(baseUrl: string): string {
  let base = String(baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) base = DEEPSEEK_BASE_URL;
  // 多数 OpenAI 兼容服务的根地址带 /v1；智谱 BigModel 带 /v4；不带版本号时补 /v1
  return /\/v\d+$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

/** 本地服务允许不填 Key；空 Key 时不发 Authorization，避免某些服务把 Bearer 空串当非法请求。 */
export function authHeaders(apiKey: string | undefined | null): Record<string, string> {
  const key = String(apiKey ?? "").trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}
