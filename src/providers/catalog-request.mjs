// A custom credential header (e.g. x-api-key) is not automatically
// stripped on redirect. Follow only redirects within the configured origin.
export async function fetchCatalog(url, { headers, signal, fetchImpl = fetch }) {
  let target = new URL(url);
  const origin = target.origin;
  const seen = new Set();
  for (;;) {
    target.hash = "";
    if (target.origin !== origin || target.username || target.password || !["http:", "https:"].includes(target.protocol)) {
      throw Object.assign(new Error("模型目录重定向超出已配置的服务地址，已停止发送凭据。"), { code: "MODEL_CATALOG_ORIGIN" });
    }
    if (seen.has(target.href)) throw new Error("模型目录出现循环重定向。");
    seen.add(target.href);
    const response = await fetchImpl(target.href, { method: "GET", headers, signal, redirect: "manual" });
    const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers?.get("location");
    if (!next) return response;
    await response.body?.cancel().catch(() => {});
    target = new URL(next, target);
  }
}
