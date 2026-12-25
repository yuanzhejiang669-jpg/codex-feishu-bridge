import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Identical opaque black squares under four distinct message IDs. Deduplication
// by image bytes would silently lose the user's separate uploads.
export const png = "iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAIAAAABc2X6AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAKklEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAODXAEtQAAGPJpE5AAAAAElFTkSuQmCC";
export const fixtures = { codex: "gpt-6.3-astra", claude: "claude-sonnet-4-6", antigravity: "gemini-4-neon" };

export function environment(home) {
  const env = { NO_PROXY: "localhost,127.0.0.1", HTTPS_PROXY: "http://127.0.0.1:1",
    HTTP_PROXY: "http://127.0.0.1:1", ALL_PROXY: "http://127.0.0.1:1", DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", HOME: home, USERPROFILE: home };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "LANG", "ProgramFiles", "SystemDrive"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  for (const k of ["CODEX_HOME", "GEMINI_CLI_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME",
    "TEMP", "TMP", "LOCALAPPDATA", "APPDATA"]) {
    env[k] = path.join(home, k);
    fs.mkdirSync(env[k], { recursive: true });
  }
  return env;
}

export function reply(res, route, model, text = "LOCAL_OK") {
  const id = randomUUID();
  const sse = (name, value) => res.write((name ? "event: " + name + "\n" : "") + "data: " + JSON.stringify(value) + "\n\n");
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  if (route.endsWith("/responses")) {
    const item = { type: "message", id: "msg_" + id, role: "assistant", status: "completed",
      content: [{ type: "output_text", text, annotations: [] }] };
    const response = { id: "resp_" + id, object: "response", status: "in_progress", output: [] };
    sse("response.created", { type: "response.created", response });
    sse("response.output_item.done", { type: "response.output_item.done", item, output_index: 0 });
    sse("response.completed", { type: "response.completed", response: { ...response, status: "completed", output: [item] } });
  } else if (route.endsWith("/messages")) {
    const message = { id: "msg_" + id, type: "message", role: "assistant", model, content: [], stop_reason: null,
      stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } };
    for (const event of [{ type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 } }, { type: "message_stop" }]) sse(event.type, event);
  } else {
    sse("", { candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, modelVersion: model });
  }
  res.end();
}
