import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Isolated static renderer + stub IPC. No desktop application, account,
// installer, real secret or external network is used by this smoke test.
const base = fileURLToPath(new URL("../apps/desktop/src/renderer/", import.meta.url));
const executablePath = [process.env.BROWSER_BIN, process.env.EDGE_BIN,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/chromium", "/usr/bin/google-chrome"]
  .find(file => file && fs.existsSync(file));
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage();
  const faults = [];
  page.setDefaultTimeout(6_000);
  page.on("pageerror", error => faults.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = path.resolve(base, "." + url.pathname);
    if (url.origin === "https://renderer.invalid" && file.startsWith(base) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return route.fulfill({ path: file });
    }
    return route.abort();
  });
  await page.addInitScript(() => {
    let seq = 0;
    window.bridgeDesktop = {
      getVersion: async () => "fixture",
      getState: async () => ({ setup: { managedSpaces: [], managedBots: ["one", "two"].map(name => ({
        name, label: name, engine: "codex", workspace: name, profile: name,
      })) }, settings: { ownerOpenId: "" }, engine: {}, app: {}, update: {} }),
      onUpdateState(cb) { window.updateCb = cb; },
      onBotRestartProgress(cb) { window.restartCb = cb; },
      checkBotReadiness: async () => ({}),
      saveLarkSecret: async () => { throw new Error("fixture: save failed"); },
      readBotLogs: async () => ({ exists: true, text: Array.from({ length: 180 + ++seq }, (_, i) => "log" + i).join("\n") }),
    };
  });
  await page.goto("https://renderer.invalid/index.html");
  await page.click('button[data-view="system"]');
  const input = page.locator("#input-owner-open-id");
  await input.fill("pending-untouched");
  await page.evaluate(() => {
    window.updateCb({ status: "checking" });
    window.restartCb({ total: 2, completed: 1 });
  });
  assert.equal(await input.inputValue(), "pending-untouched");
  assert.equal(await input.evaluate(el => el === document.activeElement), true);

  const open = name => page.evaluate(async n => (await import("/components/bot-drawer.js")).openBotDrawer(n), name);
  await open("one");
  const label = page.locator("#cfg-label");
  await label.fill("本人草稿");
  await label.evaluate(el => el.setSelectionRange(1, 3));
  await page.evaluate(() => window.restartCb({ total: 2, completed: 2 }));
  assert.deepEqual(await label.evaluate(el => [el.value, el.selectionStart, el.selectionEnd, el === document.activeElement]),
    ["本人草稿", 1, 3, true]);
  await page.click('[data-dtab="logs"]');
  const box = page.locator("#log-viewer-box");
  await page.waitForFunction(() => document.querySelector("#log-viewer-box")?.textContent.includes("log180"));
  const pos = await box.evaluate(el => { el.scrollTop = 51; return el.scrollTop; });
  assert.ok(pos > 0);
  await page.click("#btn-log-refresh");
  await page.waitForFunction(() => document.querySelector("#log-viewer-box")?.textContent.includes("log181"));
  assert.equal(await box.evaluate(el => el.scrollTop), pos);
  await page.click('[data-dtab="config"]');
  assert.equal(await label.inputValue(), "本人草稿");
  await page.fill("#cfg-lark-secret", "synthetic-input");
  await page.click("#btn-lark-secret-save");
  assert.equal(await page.isEnabled("#btn-lark-secret-save"), true);
  await open("two");
  assert.equal(await label.inputValue(), "two");
  assert.equal(await page.inputValue("#cfg-lark-secret"), "");
  assert.deepEqual(faults, []);
  console.log("Renderer passed: settings, focus, caret, drawer, logs, failed save, Bot isolation");
} finally {
  await browser.close();
}
