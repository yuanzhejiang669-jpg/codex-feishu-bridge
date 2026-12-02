const PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];

function readEnvInsensitive(env, name) {
  if (!env || typeof env !== "object") return { found: false, key: "", value: "" };
  const target = String(name || "").toLowerCase();
  for (const [key, raw] of Object.entries(env)) {
    if (key.toLowerCase() !== target) continue;
    const value = raw === undefined || raw === null ? "" : String(raw).trim();
    return { found: value !== "", key, value };
  }
  return { found: false, key: "", value: "" };
}

function hasProxyEnv(env = process.env) {
  return PROXY_ENV_KEYS.some((key) => readEnvInsensitive(env, key).found);
}

function withNodeEnvProxy(env = process.env) {
  const next = { ...(env || {}) };
  const existing = readEnvInsensitive(next, "NODE_USE_ENV_PROXY");
  if (existing.found) return next;
  if (hasProxyEnv(next)) {
    next.NODE_USE_ENV_PROXY = "1";
  }
  return next;
}

function isLoopbackUrl(input) {
  try {
    const raw = typeof input === "string" ? input : input?.url || String(input || "");
    const parsed = new URL(raw);
    const host = String(parsed.hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || host === "0:0:0:0:0:0:0:1" || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

function resolveElectronNetFetch(injectedElectron = null) {
  let electron = injectedElectron;
  if (!electron) {
    if (!process.versions?.electron) return null;
    try {
      electron = require("electron");
    } catch {
      return null;
    }
  }
  if (!electron?.net || typeof electron.net.fetch !== "function") return null;
  if (electron.app && typeof electron.app.isReady === "function" && !electron.app.isReady()) return null;
  return electron.net.fetch.bind(electron.net);
}

function createDesktopFetch(options = {}) {
  const fallback = options.fallbackFetch || ((url, init) => globalThis.fetch(url, init));
  return function desktopFetchImpl(url, init) {
    if (!isLoopbackUrl(url)) {
      const electronFetch = resolveElectronNetFetch(options.electron);
      if (electronFetch) return electronFetch(url, init);
    }
    return fallback(url, init);
  };
}

const desktopFetch = createDesktopFetch();

module.exports = {
  createDesktopFetch,
  desktopFetch,
  hasProxyEnv,
  isLoopbackUrl,
  withNodeEnvProxy,
};
