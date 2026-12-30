# Antigravity Feishu Bots

Antigravity Bots run the installed official `agy acp` process. Feishu is the message transport; native Antigravity executes model calls, tools, permissions, Skills, session persistence and compaction.

Owner `/plan` uses the current conversation and the ACP plan mode. The command shares the main writer and the owner's configured MCP scope. The separate `/btw` session does not receive a plan approval. ACP can return an empty mode acknowledgement before a later update. A conflicting mode cannot produce an actionable plan. See the [planning and approval contract](native-input-contract.md).

## Setup

Owner messages retain their wording through ACP. With agy 1.6.3 and 1.6.4, full long input reached the CLI while the local simulated service observed clipping near 192,000 UTF-8 bytes. Bridge warns about this risk. Test the exact version before assuming a size or a charge. See the [input matrix](native-capability-matrix.md).

Install Antigravity CLI 1.5 or later and sign in using the native CLI (or configure a native Gemini API channel in **渠道与账号 → Antigravity**). In the desktop client, click top-right **+ 新建 Bot**, choose **Antigravity**, switch to **批量空间工厂 (1-16)** to preview your batch (for example 1–10 Bots), and generate the queue. Then open the **当前队列** tab in the wizard and scan each registration QR with the Feishu account that should own the applications (or use **单个创建 → 已有 App ID / App Secret 手动创建** if you already created the Feishu apps). The registration uses the same SDK preset and permission policy as Codex Bots.

Each Bot has a workspace. All Antigravity Bots share `antigravity-home`, `antigravity-tools` and `antigravity-shared-sessions` under the desktop data root. A new chat starts a separate session. Existing selections survive restarts. Use `/list` to browse accessible history and `/switch` or `/resume` with an index or ID to continue another Bot's session. The original workspace and native session ID remain unchanged. A cross-process lease prevents two Bots from executing the same session simultaneously.

## Official accounts

On Windows, `--gemini-dir` does **not** isolate official authentication: the native CLI uses the shared Windows Credential Manager entry `gemini:antigravity`. The client saves opaque snapshots encrypted with Electron safeStorage. Snapshot data is never hydrated into environment variables or used to call private model endpoints.

Use **渠道与账号 → Antigravity** to save the current login with an alias. To add another login, close the native App/CLI, open the official login window, use the CLI's `/logout` and sign-in flow, close that window, and save another alias. Switching is manual and requires all Antigravity runs and native clients to be idle/closed. The login window also blocks official Bot runs while login is in progress. There is no automatic quota/account rotation. Other operating systems use their native current login; encrypted account switching in this version is Windows-only.

Official ACP integration reference: https://antigravity.google/docs/ide/extensions/acp/

Native account/plan conditions: https://antigravity.google/docs/faq

## Third-party channels

The native Gemini API path uses `GEMINI_API_KEY` and `GOOGLE_GEMINI_BASE_URL`, plus an explicit `modelProvider: "gemini"` in native settings. Each API channel has a separate `antigravity-api-CHANNEL_ID` application-data directory to prevent fallback to the shared official login or concurrent settings conflicts. Endpoints must implement Gemini GenerateContent streaming. Save verifies the native model directory and a real streamed generation before storing the key. Keys are encrypted separately under `antigravity-provider-credentials` and loaded by idle Bot restarts.

Check the active ACP model, its effort levels and the model returned by the selected channel. Native auxiliary requests can also contain user material. Never select a different model or account to make a failed operation appear successful. A channel change may create a new native conversation with a disclosed history excerpt. Returning to an earlier channel requires a fresh binding check.

## Commands and tools

See the [command table](native-capability-matrix.md) for all Bridge routes and aliases. Native input uses `session/prompt`. An additional prompt while the current one runs transfers the response stream to the most recent active request in the verified version.

Antigravity has a [terminal side question](https://antigravity.google/docs/commands/btw/). The 1.6.3 and 1.6.4 ACP sessions omitted `/btw`. Plain text beginning with that command entered its conversation. Bridge uses an independent `session/fork` on compatible managed records. If the parent is unavailable, the result notes the gap. Local main-chat history stays out of the side prompt. Concurrent requests to clone the same parent in one Bot wait for the previous clone. Their subsequent prompts and tool calls can overlap. It does not prepend read-only behavior to owner questions. A fork may affect shared files and external services under its native permissions. Planning requests native ACP `plan` in the primary conversation without a Bridge-authored prompt. A later mode event can follow an empty acknowledgement. A contradictory mode stops the preview. The active native session determines which tools it offers. A reply to a question cannot grant tool permission. `/mode plan` remains a separate persistent setting.

Use **继续插问** on the latest answer to continue the same valid temporary record. Selecting an earlier branch or removing previously sent material may require a new branch. Verify the workspace, selected files and the owner before each request. `always-proceed` is a process switch. Starting with 0.10.96, selecting **均完全执行** or sending `/mode always-proceed` in the verified owner's private chat grants that process switch to the main session, steering and the owner's side questions and follow-ups. These processes can change the same files without an individual prompt. Old main-only settings keep their original scope until explicitly reselected. Use `/mode` to inspect the scope and `/mode default` to return to interactive approval. Passive previews keep their restricted process. Temporary owner plans have a separate opt-in. Use `/mode always-proceed --include-plans` to enable that grant or `/mode always-proceed --exclude-plans` to remove it. ACP still requests `plan`. Commands can run and change files before plan confirmation. Ordinary full execution alone never enables the planning switch. Only live requests with a unique one-time option can receive an owner decision. Host ticket cancellation follows [ACP request cancellation](https://agentclientprotocol.com/protocol/v1/cancellation).

In 1.6.3 and 1.6.4, an observed `ask_question` pending event can be followed by an `end_turn` receipt. Use the same conversation to answer with text. The CLI rejected media in the answer itself. When a plan answer also selects a new file, Bridge submits the file in a subsequent turn. In a side conversation use its question card. An ordinary JSON reply cannot create a question or approval. Read the [mode and input contract](native-input-contract.md).

The client reports media and embedded-context capabilities at initialization. For 1.6.3, 1.6.4 and 1.6.6, use the measured limits of 20 MiB per decoded block and 30 MiB in aggregate. Preserve oversize and unsupported originals as resource links. Explicitly report links separately from delivered bytes. A video thumbnail does not count as an extra uploaded image. In loopback tests, the main provider request retained linked paths but lost inline media paths, including embedded resource URIs. For verified owner uploads the adapter adds one separate JSON address list for inline files on these three verified versions. The leading command and media bytes remain unchanged.

`/delete` previews managed records before confirmation. Native desktop conversations are only unlinked from Bridge. Workspace files remain in place.

The host can pass explicit stdio, HTTP or SSE MCP definitions. The native loader owns the project and profile configuration. A foreign `.mcp.json` is not implicitly trusted. An empty ACP list alone cannot enforce disabling native servers. The optional `feishu_bridge` server binds delivery to the current chat. A side request must never replace the foreground context. See [ACP setup](https://antigravity.google/docs/ide/extensions/acp/).

Use current session usage events to display context capacity. A decline in token usage alone does not confirm a completed compaction.

## Ambiguous completion

With agy 1.6.4 the ACP stream can return identical text and `end_turn` for a quoted diagnostic and an upstream HTTP error. A usage event after the last text chunk helps distinguish measured examples. Cumulative token counts alone can include earlier tool calls. Bridge preserves the text and flags uncertainty when this distinction is unavailable. Structured RPC errors and cancellation still take precedence. Recheck with `npm run smoke:bridge-transport -- antigravity diagnostic` and the [regression guide](native-regression-guide.md).

## Verification

Start with `npm run check:native` and `npm run smoke:native-inputs` in an isolated test environment. For authorized live tests only, review the following scripts and verify the recipient, channel and data before executing.

```powershell
$env:ANTIGRAVITY_CLI_BIN = 'C:\path\to\agy.exe'
node scripts/smoke-antigravity.mjs C:\path\to\test-output
node scripts/smoke-antigravity-provider.mjs C:\path\to\test-output
```

The first uses the current official account to verify an MCP invocation, native session continuation and cancellation. The second uses a local fake-key Gemini server to verify actual native HTTP routing and SSE parsing; it does not prove compatibility with an arbitrary third-party service.
