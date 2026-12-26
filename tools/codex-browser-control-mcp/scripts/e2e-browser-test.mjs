import { createServer } from "node:net";
import { createServer as serve } from "node:http";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "src", "server.mjs");

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

function startRpc(extensionPort) {
  const child = spawn(process.execPath, [server], {
    cwd: root,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      BROWSER_CONTROL_EXTENSION_PORT: String(extensionPort),
      BROWSER_CONTROL_EXTENSION_TOKEN: "e2e-test-token",
      BROWSER_CONTROL_EXTENSION_BRIDGE: "0",
    },
  });
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 1;

  lines.on("line", (line) => {
    const message = JSON.parse(line);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));

  function request(method, params) {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, 30000);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
  }

  async function tool(name, args = {}) {
    const result = await request("tools/call", { name, arguments: args });
    if (result.isError) throw new Error(result.content?.[0]?.text || `${name} failed`);
    return JSON.parse(result.content[0].text);
  }

  return { child, request, tool };
}

const browserPort = await freePort();
const extensionPort = await freePort();
const rpc = startRpc(extensionPort);
let stopped = false;
let started = false;
let visits = 0;
const newTargetAttempts = [];
const slow = serve((req, res) => {
  if (req.url.startsWith("/json/new?")) {
    newTargetAttempts.push(req.method);
    return res.destroy();
  }
  if (req.url === "/start") {
    visits++;
    res.writeHead(302, { location: "/target" }); res.end(); return;
  }
  if (req.url !== "/target") { res.writeHead(204); res.end(); return; }
  setTimeout(() => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<title>Delayed target</title><body><p>ready-document</p>" +
      "<input id='plain' value='visible-fact'><input type='password' id='pass' value='synthetic-pwd-41'>" +
      "<textarea name='apiKey'>synthetic-key-23</textarea></body>");
  }, 350);
});
await new Promise(resolve => slow.listen(0, "127.0.0.1", resolve));

try {
  await rpc.request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "browser-e2e-test", version: "0.1.0" },
  });

  const launch = await rpc.tool("browser_start", {
    port: browserPort,
    headless: true,
    url: "about:blank",
    timeoutMs: 20000,
  });

  started = launch.started === true;
  if (!started) throw Error("Test requires its own browser process");
  const delayedURL = `http://127.0.0.1:${slow.address().port}/start`;
  const delayed = await rpc.tool("browser_open", { port: browserPort, url: delayedURL, timeoutMs: 9000 });
  assert.equal(delayed.title, "Delayed target");
  assert.equal(new URL(delayed.url).pathname, "/target");
  assert.equal(visits, 1);
  const params = { port: browserPort, tabId: delayed.tabId };
  // A missing target receipt is ambiguous. Retrying with another verb might create a duplicate tab.
  await assert.rejects(rpc.tool("browser_open", { port: slow.address().port, url: delayedURL }));
  assert.deepEqual(newTargetAttempts, ["PUT"]);

  // Keep successes in order even when a CDP evaluation fails in the middle.
  const commands = ["20 + 1", "throw Error('deliberate fixture failure')", "20 + 3"].map(expression => ({
    method: "Runtime.evaluate", params: { expression, returnByValue: true },
  }));
  for (const stopOnError of [true, false]) {
    const result = await rpc.request("tools/call", { name: "browser_generic_command",
      arguments: { ...params, command: { cmd: "batch", commands, stopOnError } } });
    assert.equal(result.isError, true);
    const steps = JSON.parse(result.content[0].text).result;
    assert.deepEqual(steps.map(step => step.ok), stopOnError ? [true, false] : [true, false, true]);
    assert.equal(steps[0].result.result.value, 21);
    assert.match(steps[1].error, /deliberate fixture failure/);
    if (!stopOnError) assert.equal(steps[2].result.result.value, 23);
  }
  const nav2 = await rpc.tool("browser_open", { ...params, newTab: false, url: delayedURL });
  assert.equal(nav2.title, "Delayed target");
  assert.equal(visits, 2);
  const blank = await rpc.tool("browser_open", { port: browserPort, url: "about:blank" });
  assert.equal(blank.url, "about:blank");
  for (const [tool, extra] of [
    ["browser_snapshot", {}], ["browser_scan", { engine: "simple" }], ["browser_scan", {}],
    ["browser_locator_find", { selector: "#pass" }],
  ]) {
    const data = JSON.stringify(await rpc.tool(tool, { ...params, ...extra }));
    assert.ok(!data.includes("synthetic-pwd-41") && !data.includes("synthetic-key-23"), tool + " exposed a private value");
    if (tool !== "browser_locator_find") assert.ok(data.includes("ready-document"), tool + " lost the page");
  }
  await rpc.tool("browser_trace_start", {});
  await rpc.tool("browser_type", { ...params, selector: "#pass", value: "synthetic-typed-443", clear: true });
  const live = await rpc.tool("browser_eval", { ...params, script: "({ custom: document.querySelector('#pass').value })" });
  assert.ok(JSON.stringify(live).includes("synthetic-typed-443"));
  const trace = await rpc.tool("browser_trace_stop", { export: true });
  const recording = await readFile(trace.exported, "utf8");
  assert.ok(!recording.includes("synthetic-typed-443"));
  assert.ok(!recording.includes("document.querySelector"));
  const html = [
    "<!doctype html>",
    "<title>Codex Browser E2E</title>",
    "<label>Name <input id='name'></label>",
    "<button id='go' onclick=\"document.body.dataset.clicked='yes'\">Go</button>",
  ].join("");
  const opened = await rpc.tool("browser_open", {
    port: browserPort,
    url: `data:text/html,${encodeURIComponent(html)}`,
    timeoutMs: 10000,
  });

  const baseline = await rpc.tool("browser_snapshot", {
    port: browserPort,
    tabId: opened.tabId,
    incremental: true,
    resetCache: true,
  });
  if (!baseline.baseline || !baseline.snapshot?.elements?.length) {
    throw new Error("incremental browser_snapshot did not return an initial baseline");
  }

  const workflow = await rpc.tool("browser_workflow", {
    defaults: { port: browserPort, tabId: opened.tabId },
    steps: [
      { tool: "browser_type", args: { selector: "#name", value: "Codex", clear: true } },
      { tool: "browser_click", args: { selector: "#go" } },
      { tool: "browser_eval", args: { script: "({ value: document.querySelector('#name').value, clicked: document.body.dataset.clicked })" } },
    ],
  });
  if (!workflow.ok || workflow.completedSteps !== 3 || workflow.results?.[2]?.data?.result?.value?.clicked !== "yes") {
    throw new Error(`browser_workflow returned unexpected results: ${JSON.stringify(workflow)}`);
  }

  const observed = await rpc.tool("browser_observe", {
    port: browserPort,
    tabId: opened.tabId,
    actionScript: "console.error('e2e-observed-error'); document.body.dataset.observed='yes'; return location.href;",
    durationMs: 100,
  });
  if (!observed.ok || observed.counts?.console < 1 || !observed.events?.some((event) => event.type === "console")) {
    throw new Error(`browser_observe did not capture the console event: ${JSON.stringify(observed)}`);
  }

  const delta = await rpc.tool("browser_snapshot", {
    port: browserPort,
    tabId: opened.tabId,
    incremental: true,
  });
  if (delta.baseline || !delta.changed || (!delta.text?.changed && !delta.counts?.added && !delta.counts?.removed && !delta.counts?.changed)) {
    throw new Error(`incremental browser_snapshot did not report page changes: ${JSON.stringify(delta)}`);
  }

  const evaluated = await rpc.tool("browser_eval", {
    port: browserPort,
    tabId: opened.tabId,
    script: "({ value: document.querySelector('#name').value, clicked: document.body.dataset.clicked })",
  });
  if (evaluated.result?.value?.value !== "Codex" || evaluated.result?.value?.clicked !== "yes") {
    throw new Error(`Unexpected page state: ${JSON.stringify(evaluated)}`);
  }

  const screenshot = await rpc.tool("browser_screenshot", {
    port: browserPort,
    tabId: opened.tabId,
    path: "screenshots/e2e-browser-test.png",
    timeoutMs: 10000,
  });
  if (!screenshot.path) throw new Error("screenshot did not return a path");

  await rpc.tool("browser_stop", { port: browserPort, timeoutMs: 10000 });
  stopped = true;
  console.log(`OK: browser e2e passed on port ${browserPort}; screenshot=${screenshot.path}`);
} finally {
  slow.close();
  slow.closeAllConnections();
  if (started && !stopped) {
    await rpc.tool("browser_stop", { port: browserPort, timeoutMs: 3000 }).catch(() => {});
  }
  rpc.child.kill();
}
