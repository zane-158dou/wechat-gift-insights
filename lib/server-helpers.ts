/** Shared boundaries for optional external services. No secrets are persisted. */
export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "INVALID_REQUEST") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function jsonResponse(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return jsonResponse({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
    return jsonResponse({ error: "服务响应超时，请稍后重试。", code: "UPSTREAM_TIMEOUT" }, 504);
  }
  // Fetch errors may contain URLs with API keys: never forward their message.
  return jsonResponse({ error: "暂时无法连接外部服务，请检查配置后重试。", code: "UPSTREAM_UNAVAILABLE" }, 502);
}

export async function runtimeSecret(name: string): Promise<string> {
  try {
    const { env } = await import("cloudflare:workers");
    const value = (env as unknown as Record<string, unknown>)[name];
    if (typeof value === "string") return value.trim();
  } catch {
    // Node development and tests have no cloudflare:workers module.
  }
  return typeof process !== "undefined" ? (process.env[name] ?? "").trim() : "";
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    throw new ApiError("请从本站页面发起请求。", 403, "ORIGIN_MISMATCH");
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    throw new ApiError("请从本站页面发起请求。", 403, "ORIGIN_MISMATCH");
  }
}

export async function boundedText(response: Request | Response, maxBytes: number): Promise<string> {
  const advertisedLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(advertisedLength) && advertisedLength > maxBytes) {
    throw new ApiError("数据过大，请减少本次处理的内容。", 413, "PAYLOAD_TOO_LARGE");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let value = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new ApiError("数据过大，请减少本次处理的内容。", 413, "PAYLOAD_TOO_LARGE");
      }
      value += decoder.decode(chunk.value, { stream: true });
    }
    return value + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  assertSameOrigin(request);
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    throw new ApiError("请求需使用 JSON 格式。", 415, "JSON_REQUIRED");
  }
  let value: unknown;
  try {
    value = JSON.parse(await boundedText(request, 128 * 1024));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("请求中的 JSON 无法解析。", 400, "INVALID_JSON");
  }
  if (!value || Array.isArray(value) || typeof value !== "object") {
    throw new ApiError("请求内容必须是 JSON 对象。", 400, "INVALID_JSON");
  }
  return value as Record<string, unknown>;
}

export function stringField(value: unknown, maxLength = 256): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > maxLength) {
    throw new ApiError("输入字段的类型或长度不正确。");
  }
  return value.trim();
}

export function numericField(value: unknown, min: number, max: number, fallback?: number): number {
  if (value !== undefined && (typeof value !== "number" && typeof value !== "string" || typeof value === "string" && !value.trim())) {
    throw new ApiError("请输入有效的数值。");
  }
  const n = value === undefined && fallback !== undefined ? fallback : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ApiError("数值不在支持的范围内。");
  }
  return n;
}

export async function fetchJson(
  url: string | URL,
  options: RequestInit = {},
  service = "外部服务",
  timeoutMs = 20_000,
  maxBytes = 2 * 1024 * 1024,
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "application/json", ...options.headers },
  });
  if (!response.ok) {
    let detail = "";
    try {
      const failure = JSON.parse(await boundedText(response, 32 * 1024));
      const raw = failure?.error?.message ?? failure?.message;
      if (typeof raw === "string") {
        detail = raw.replace(/[\r\n\t]/g, " ").replace(/<[^>]*>/g, "");
        const auth = new Headers(options.headers).get("authorization")?.replace(/^Bearer\s+/i, "");
        const queryKey = new URL(url).searchParams.get("key");
        for (const secret of [auth, queryKey]) {
          if (secret) detail = detail.split(secret).join("[已隐藏]");
        }
        detail = detail.replace(/sk-[A-Za-z0-9_-]{6,}/g, "[已隐藏]").slice(0, 200);
      }
    } catch { /* Error detail is optional and is never trusted as markup. */ }
    const message = response.status === 401 || response.status === 403
      ? `${service}拒绝访问，请核对密钥、权限和服务开通状态。`
      : response.status === 429
        ? `${service}调用频率或可用额度达到限制，请稍后重试。`
        : `${service}返回错误（HTTP ${response.status}）${detail ? `：${detail}` : "，请稍后重试。"}`;
    throw new ApiError(message, response.status === 429 ? 429 : 502, "UPSTREAM_ERROR");
  }
  let value: unknown;
  try {
    value = JSON.parse(await boundedText(response, maxBytes));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(`${service}没有返回可解析的 JSON。`, 502, "UPSTREAM_INVALID_JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(`${service}返回的数据结构不正确。`, 502, "UPSTREAM_INVALID_JSON");
  }
  return value as Record<string, unknown>;
}

/** Amap uses [] for some absent scalar fields. */
export function providerText(value: unknown): string {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

export function publicHttpsBase(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new ApiError("请填写完整的 HTTPS Mealie 地址。"); }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const blockedSuffixes = ["localhost", ".localhost", ".local", ".internal", ".lan", ".home", ".test", ".invalid", ".example", ".onion", ".svc", ".arpa"];
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || url.search || url.hash || host.includes(":") || /^\d+(\.\d+)*$/.test(host) || !host.includes(".") || blockedSuffixes.some((suffix) => host === suffix || host.endsWith(suffix)) || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(host)) {
    throw new ApiError("Mealie 需要可公开访问的 HTTPS 域名，不支持本机、内网、IP 地址或带登录信息的 URL。");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
