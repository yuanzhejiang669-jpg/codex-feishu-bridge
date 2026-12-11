import assert from "node:assert/strict";
import test from "node:test";

import { evaluateActionGuard } from "../tools/codex-android-control-mcp/src/guard.mjs";
import { extractCompactElements } from "../tools/codex-android-control-mcp/src/ui-parser.mjs";
import { TOOLS } from "../tools/codex-android-control-mcp/src/server.mjs";

test("v0.10.50 codex-android-control-mcp: exposes 16 T0 tools, redacts passwords, and enforces payment guardrails", () => {
  assert.equal(TOOLS.length, 16);
  const xml = `<?xml version='1.0' encoding='UTF-8' ?>
  <hierarchy rotation="0">
    <node index="0" text="secretPin" resource-id="com.app:id/pwd" class="android.widget.EditText" package="com.app" clickable="true" enabled="true" password="true" bounds="[20,40][500,120]" />
    <node index="1" text="立即支付" resource-id="com.app:id/pay" class="android.widget.Button" package="com.app" clickable="true" enabled="true" bounds="[20,160][500,240]" />
  </hierarchy>`;
  const parsed = extractCompactElements(xml, { screenWidth: 1080, screenHeight: 2400 });
  assert.equal(parsed.elements.length, 2);
  assert.equal(parsed.elements[0].text, "••••");
  assert.equal(JSON.stringify(parsed).includes("secretPin"), false);

  const blockedPay = evaluateActionGuard({
    action: "tap",
    packageName: "com.eg.android.AlipayGphone",
    targetElement: parsed.elements[1],
  });
  assert.equal(blockedPay.allowed, false);
  assert.equal(blockedPay.blocked, true);
  assert.equal(blockedPay.requires_user_confirmation, true);
});
