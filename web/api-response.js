// Gateways can return HTML even for an API URL. Never expose or parse that page
// as application data, and handle expired sessions before attempting JSON.
export async function readAPIResponse(response, onUnauthorized) {
  if (response.status === 401) {
    onUnauthorized?.();
    throw new Error("登录已过期，请重新登录");
  }
  const unavailable =
    response.status >= 500
      ? `服务暂时不可用（HTTP ${response.status}），请稍后重试`
      : response.status === 429
        ? "请求过于频繁，请稍后重试"
        : `接口返回异常（HTTP ${response.status}），请稍后重试`;
  if (
    !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(
      response.headers.get("Content-Type") || "",
    )
  )
    throw new Error(unavailable);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(unavailable);
  }
  if (!data || typeof data !== "object") throw new Error(unavailable);
  if (!response.ok || data.error) {
    // Only the portal's plain JSON error string is suitable for display.
    // Edge/proxy error objects may contain internal diagnostic HTML or URLs.
    const message =
      typeof data.error === "string" &&
      !/<(?:!doctype|html|script)\b/i.test(data.error)
        ? data.error.slice(0, 500)
        : unavailable;
    throw new Error(message);
  }
  return data;
}
