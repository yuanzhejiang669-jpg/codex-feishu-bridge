import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { environment } from "../../scripts/native-smoke-fixtures.mjs";
import { planFixture } from "../../scripts/native-plan-fixture.mjs";
import assert from "node:assert/strict";
import { createEventDispatcher } from "../../src/runtime/event-dispatcher.mjs";

// The interaction fixtures inject one reply producer per engine. Project it
// onto the primary runner boundary so the former tests for isolated plans
// also exercise ownership, a real native cursor and the one-use action.
export function mockPlanRunner(runtime) {
  const engine = runtime.CONFIG.engine || "codex";
  const service = engine === "codex" ? runtime : runtime[engine + "Bridge"];
  const dispatcher = createEventDispatcher({ chatIdOf: e => e.chat_id, messageIdOf: e => e.message_id });
  runtime.eventDispatcher ??= dispatcher;
  runtime.eventDispatcher.reserveTurn ??= dispatcher.reserveTurn;
  runtime.createRunState = () => ({ meta: {} });
  let revision = 0;
  runtime.runCodex = async (event, session, state, _, { nativePlan: plan }) => {
    assert.equal(plan.action, "plan");
    assert.equal(JSON.parse(event.content).text, plan.prompt);
    assert.equal(plan.attachments, event.attachments);
    const key = engine === "codex" ? "codexThreadId" : engine + "SessionId";
    const id = session[key] ||= "native-" + session.id;
    if (plan.cursor) {
      assert.equal(plan.cursor.id, id);
      assert.equal(plan.cursor.revision, revision);
    }
    plan.bind(id);
    const text = await service.askSide(session, { ...plan, kind: "plan" });
    return { text, planCursor: { id, revision: ++revision } };
  };
}

export async function primaryPlan(bridge, session, request) {
  const noop = () => {};
  const plan = { bind: noop, onApproval: noop, onRestriction: noop, onProgress: noop, onTool: noop,
    onInputStage: noop, isCurrent: () => true, ...request, action: "plan" };
  const state = { blocks: [], meta: {}, terminal: "running" };
  const event = { ...request.ownerEvent, attachments: request.attachments || [] };
  const result = await bridge.run(event, session, state, noop, request.prompt, { nativePlan: plan });
  return result.text;
}

export async function codexPrimary(t, client, { model, prompt, reasoning, attachments = [], onAttachments, overrides = {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfb-plan-protocol-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const f = planFixture({ root, cwd: root, engine: "codex", model, env: environment(path.join(root, "env")),
    client: Object.assign(client, { child: { pid: 321 }, drainNotifications: () => 0, stderrText: () => "" }),
    bin: "fixture", overrides });
  t.after(() => f.close());
  f.selection.reasoning = reasoning || "";
  const submit = f.rt.runCodex;
  let result;
  f.rt.runCodex = async (event, session, state, update, options) => {
    result = await submit(event, session, state, update, options);
    onAttachments?.(state.attachmentDelivery);
    return result;
  };
  await f.command("/plan " + prompt, attachments);
  if (f.errors.length) throw f.errors[0];
  assert.ok(f.token(), f.replies.join("\n"));
  return result.text;
}
