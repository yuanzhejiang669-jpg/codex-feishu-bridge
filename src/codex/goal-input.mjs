import { codexAudioOptions } from "./audio-input.mjs";

// Activating a goal can start an idle turn immediately. Validate and store
// the objective paused, submit its material as one native user input, and
// activate only after the CLI acknowledges that turn. Never insert raw history.
export function rejectedFinishedTurn(error) {
  return error?.method === "turn/steer" && [-32600, -32602].includes(error.code) &&
    /^no active turn to steer\b/i.test(error.message);
}

export async function setGoalWithFiles(run, patch, event, { validate, turnParams, steerParams, ensureLive, onAttachments }) {
  const { client, threadId, session } = run;
  const set = fields => client.request("thread/goal/set", { threadId, ...fields }, 60_000);
  const opts = { ...await codexAudioOptions(client, run.model, event.attachments || [], threadId), onAttachments };
  const files = await validate(event.attachments || []);
  if (!files || (!files.length && !event.cardReferences?.length) || event.cardReferences?.some(item => !item.isCurrent?.())) {
    throw Object.assign(new Error("目标资料不可用，未提交。"), { code: "SIDE_INPUT" });
  }
  ensureLive();
  const paused = await set({ ...patch, status: "paused" });
  let stage = "preparing";
  try {
    if (paused?.goal?.status !== "paused") throw new Error("未确认暂停状态");
    event = { ...event, attachments: await validate(files) };
    ensureLive();
    let turnId;
    if (run.turnActive && run.currentTurnId) {
      const params = steerParams(threadId, run.currentTurnId, event, patch.objective, opts);
      stage = "sending";
      try {
        const result = await client.request("turn/steer", params, 60_000);
        if (!result?.turnId) throw new Error("未收到追加要求的回合标识");
        turnId = result.turnId;
      } catch (error) {
        if (!rejectedFinishedTurn(error)) throw error;
        stage = "preparing";
      }
    }
    if (!turnId) {
      ensureLive();
      const { input, clientUserMessageId } = turnParams(threadId, event, patch.objective, session, opts);
      // Inherit the thread's sandbox and approval policy.
      stage = "sending";
      const result = await client.request("turn/start", { threadId, input, clientUserMessageId }, 60_000);
      turnId = result?.turn?.id;
      if (!turnId) throw new Error("未收到图文回合标识");
    }
    run.currentTurnId = turnId;
    run.turnActive = true;
    stage = "accepted";
    ensureLive();
    const result = await set({ status: "active" });
    if (!result?.goal) throw new Error("未收到目标启用回执");
    return result;
  } catch (cause) {
    const notice = stage === "accepted" ? "Codex 已接收图文回合，但未确认持续目标已启用。"
      : stage === "sending" ? "目标文字已提交，但附件回合未确认成功，未继续启用目标。"
        : "目标文字已提交，附件未发送，未继续启用目标。";
    throw Object.assign(new Error(notice, { cause }), { code: "GOAL_INPUT_INCOMPLETE", userFacing: true });
  }
}
