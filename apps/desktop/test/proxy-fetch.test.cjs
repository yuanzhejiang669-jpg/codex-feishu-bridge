const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const {
  createDesktopFetch,
  hasProxyEnv,
  isLoopbackUrl,
  withNodeEnvProxy,
} = require("../src/main/services/proxy-fetch.cjs");
const { processEnvironment } = require("../src/main/services/supervisor.cjs");

test("withNodeEnvProxy enables NODE_USE_ENV_PROXY=1 only when proxy vars exist and never overrides explicit 0", () => {
  assert.equal(hasProxyEnv({}), false);
  assert.equal(hasProxyEnv({ http_proxy: "http://127.0.0.1:7890" }), true);
  assert.equal(hasProxyEnv({ HTTPS_PROXY: "http://127.0.0.1:7890" }), true);
  assert.equal(hasProxyEnv({ ALL_PROXY: "socks5://127.0.0.1:7890" }), true);

  assert.equal(withNodeEnvProxy({ PATH: "/usr/bin" }).NODE_USE_ENV_PROXY, undefined);
  assert.equal(withNodeEnvProxy({ HTTP_PROXY: "http://127.0.0.1:7890" }).NODE_USE_ENV_PROXY, "1");
  assert.equal(withNodeEnvProxy({ https_proxy: "http://127.0.0.1:7890" }).NODE_USE_ENV_PROXY, "1");
  assert.equal(
    withNodeEnvProxy({ HTTP_PROXY: "http://127.0.0.1:7890", NODE_USE_ENV_PROXY: "0" }).NODE_USE_ENV_PROXY,
    "0",
  );
  assert.equal(
    withNodeEnvProxy({ HTTP_PROXY: "http://127.0.0.1:7890", node_use_env_proxy: "0" }).node_use_env_proxy,
    "0",
  );
});

test("createDesktopFetch routes external URLs through electron.net.fetch when ready and keeps loopback direct", async () => {
  assert.equal(isLoopbackUrl("http://127.0.0.1:18788/health"), true);
  assert.equal(isLoopbackUrl("http://localhost:3000/v1/models"), true);
  assert.equal(isLoopbackUrl("http://[::1]:18795/health"), true);
  assert.equal(isLoopbackUrl("https://chatgpt.com/backend-api/codex/models"), false);

  const calls = [];
  const fakeElectron = {
    app: { isReady: () => true },
    net: {
      fetch: async (url, init) => {
        calls.push({ kind: "electron", url, init });
        return { ok: true, status: 200 };
      },
    },
  };
  const fallbackFetch = async (url, init) => {
    calls.push({ kind: "fallback", url, init });
    return { ok: true, status: 200 };
  };

  const fetchFn = createDesktopFetch({ electron: fakeElectron, fallbackFetch });
  await fetchFn("https://chatgpt.com/backend-api/codex/models", { method: "GET" });
  await fetchFn("http://127.0.0.1:18788/health", { method: "GET" });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].kind, "electron");
  assert.equal(calls[1].kind, "fallback");

  // When Electron app is not ready yet, fall back cleanly without throwing
  const notReadyCalls = [];
  const notReadyFetch = createDesktopFetch({
    electron: { app: { isReady: () => false }, net: { fetch: async () => { throw new Error("should not call"); } } },
    fallbackFetch: async (url) => { notReadyCalls.push(url); return { ok: true }; },
  });
  await notReadyFetch("https://api.github.com/releases");
  assert.deepEqual(notReadyCalls, ["https://api.github.com/releases"]);
});

test("supervisor processEnvironment injects NODE_USE_ENV_PROXY=1 when proxy env is set and respects explicit 0", () => {
  const prevHttp = process.env.HTTP_PROXY;
  const prevHttps = process.env.HTTPS_PROXY;
  const prevAll = process.env.ALL_PROXY;
  const prevFlag = process.env.NODE_USE_ENV_PROXY;
  const restore = () => {
    for (const [k, v] of [["HTTP_PROXY", prevHttp], ["HTTPS_PROXY", prevHttps], ["ALL_PROXY", prevAll], ["NODE_USE_ENV_PROXY", prevFlag]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const tmp = os.tmpdir();
    const opts = {
      localAppData: tmp,
      dataRoot: tmp,
      defaultCodexHome: path.join(tmp, ".codex"),
      nodePath: process.execPath,
      larkCliPath: path.join(tmp, "lark-cli.exe"),
      platform: "win32",
    };

    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    delete process.env.ALL_PROXY;
    delete process.env.NODE_USE_ENV_PROXY;
    assert.equal(processEnvironment(opts, { engine: "codex" }).NODE_USE_ENV_PROXY, undefined);

    process.env.HTTPS_PROXY = "http://127.0.0.1:7890";
    assert.equal(processEnvironment(opts, { engine: "codex" }).NODE_USE_ENV_PROXY, "1");

    process.env.NODE_USE_ENV_PROXY = "0";
    assert.equal(processEnvironment(opts, { engine: "codex" }).NODE_USE_ENV_PROXY, "0");
  } finally {
    restore();
  }
});
