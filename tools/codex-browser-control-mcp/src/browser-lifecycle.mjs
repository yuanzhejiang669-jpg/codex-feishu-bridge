import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";

export function browserArguments(values = []) {
  if (!Array.isArray(values)) throw Error("Expected a list of browser flags");
  return values.map(value => {
    if (typeof value !== "string" || !/^--[A-Za-z0-9][\w-]*(?:=[^\r\n\0]*)?$/.test(value)) {
      throw Error("Pass browser flags separately as --name or --name=value");
    }
    const key = value.slice(2).split("=", 1)[0].replaceAll("_", "-").toLowerCase();
    // Keep explicit debug, profile, executable and safety boundaries authoritative.
    if (/^(?:remote-debugging.*|remote-allow-origins|user-data-dir|browser-subprocess-path|.*-cmd-prefix|.*-launcher|.*-sandbox|no-sandbox|disable-web-security|ignore-certificate-errors.*|load-extension.*|disable-extensions-except|allow-running-insecure-content|allow-file-access-from-files|disable-site-isolation-trials|unsafely-treat-insecure-origin-as-secure|js-flags|load-and-launch-app|load-plugin.*|install-extension)$/.test(key)) {
      throw Error("Launch flag conflicts with browser settings or security: " + key);
    }
    return value;
  });
}

export function launchUrl(value) {
  const url = String(value || "about:blank");
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /[\r\n\0]/.test(url)) throw Error("Supply an absolute URL for browser_start");
  return url;
}

export function launchReceipt(child, { host, executable, userDataDir, freshProfile }) {
  const record = { pid: child.pid, executable, userDataDir, host, freshProfile, startedAt: Date.now() };
  // Never serialize a ChildProcess: it also carries the spawn arguments.
  Object.defineProperty(record, "child", { value: child });
  return record;
}

export async function closeOwnBrowser(launched, port, entry, host, startupFailure = false) {
  const child = entry?.child;
  if (!child || !entry.pid || launched.get(port) !== entry || host !== entry.host ||
      (startupFailure && !entry.freshProfile) || child.pid !== entry.pid) return false;
  if (child.exitCode != null || child.signalCode != null) return true;
  const controller = new AbortController();
  const ended = once(child, "exit", { signal: controller.signal }).then(() => true, () => false);
  try {
    if (!child.kill()) return false;
    return await Promise.race([ended, wait(3000, false, { signal: controller.signal })]);
  } catch { return false; }
  finally { controller.abort(); }
}

export async function readyDocument(cdp, url, nav, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const send = (method, params = {}) => cdp.send(method, params, Math.max(1, deadline - Date.now()));
  const matches = frame => frame && (!nav.frameId || nav.frameId === frame.id)
    && (nav.loaderId ? frame.loaderId === nav.loaderId : sameLocation(frame.url + (frame.urlFragment || ""), url));
  while (Date.now() < deadline) {
    try {
      const frame = (await send("Page.getFrameTree")).frameTree?.frame;
      if (matches(frame) && !frame.unreachableUrl) {
        const reply = await send("Runtime.evaluate", { expression: "({readyState:document.readyState,url:location.href,title:document.title})", returnByValue: true });
        const page = reply.result?.value;
        if (page && ["interactive", "complete"].includes(page.readyState)
            && (url === "about:blank" || page.url !== "about:blank")
            && matches((await send("Page.getFrameTree")).frameTree?.frame)) return page;
      }
    } catch (error) {
      if (!/context|navigat|timed out/i.test(error.message)) throw error;
    }
    await wait(Math.min(100, Math.max(0, deadline - Date.now())));
  }
  return null;
}

function sameLocation(a, b) {
  try { return new URL(a).href === new URL(b).href; }
  catch { return a === b; }
}
