import test from "node:test";
import assert from "node:assert/strict";
import { acpShape, claudeShape, codexShape } from "../scripts/check-native-protocols.mjs";

test("upgrade scan detects shape changes independently of the runtime capability paths", () => {
  const init = { protocolVersion: 1, agentCapabilities: {
    _meta: { antigravity: { systemPrompt: { append: true } } },
    promptCapabilities: { image: true, audio: true, embeddedContext: true },
    sessionCapabilities: { resume: {}, fork: {}, load: {} },
  } };
  assert.deepEqual(acpShape(init).changes, []);
  delete init.agentCapabilities.sessionCapabilities.resume;
  init.agentCapabilities.promptCapabilities.document = true;
  assert.deepEqual(acpShape(init).changes, ["resume", "promptCapabilities"]);
  delete init.agentCapabilities._meta;
  assert.equal(acpShape(init).optional.systemPromptAppend, false);
  assert.ok(!acpShape(init).changes.includes("systemPrompt.append"));
  assert.ok(claudeShape("", {}).changes.includes("--tools"));
  assert.ok(claudeShape("", {}).changes.includes("initialize.current_permission_mode"));
  assert.ok(claudeShape("", {}).changes.includes("--resume"));
  assert.ok(claudeShape("--permission-mode manual", {}).changes.includes("permission-mode.plan"));
  assert.ok(!claudeShape("--permission-mode <mode>\n choices: plan,manual", {}).changes.includes("permission-mode.plan"));
  assert.ok(claudeShape("--effort", { subtype: "success" }).changes.includes("initialize.models"));
  assert.ok(claudeShape("", { subtype: "success", response: { models: [] } }).changes.includes("--permission-prompt-tool"));
  const changed = codexShape(file => file.startsWith("v2/") ? {
    definitions: { UserInput: { oneOf: [{ properties: { type: { enum: ["new"] } } }] }, ReasoningEffort: { type: "number" } },
    properties: {},
  } : { oneOf: [] });
  for (const issue of ["item/permissions/requestApproval", "turn/steer", "ReasoningEffort", "Steer.UserInput", "expectedTurnId",
    "collaborationMode/list", "review/start", "thread/turns/list", "collaborationMode.plan", "collaborationMode.default",
    "thread/turns/list.notLoaded", "item/completed.plan"]) {
    assert.ok(changed.changes.includes(issue), issue);
  }
});
