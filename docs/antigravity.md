# Antigravity Feishu Bots

Antigravity Bots run the installed official `agy acp` process. Feishu is the message transport; native Antigravity executes model calls, tools, permissions, Skills, session persistence and compaction.

## Setup

Private owner prompts retain their original whitespace, code and configuration examples through the ACP request. With agy 1.6.1 and a local Gemini endpoint, the CLI clipped the model request at 192,000 UTF-8 bytes including the opening wrapper. The Bridge sends the full text to ACP and warns when the model may miss the end. For long material, attach a UTF-8 file and ask the engine to read it in sections and verify the last line. Tool permissions still apply. See [input handling](configuration-and-security.md#输入长度与送达状态).

Install Antigravity CLI 1.5 or later and sign in using the native CLI (or configure a native Gemini API channel in **渠道与账号 → Antigravity**). In the desktop client, click top-right **+ 新建 Bot**, choose **Antigravity**, switch to **批量空间工厂 (1-16)** to preview your batch (for example 1–10 Bots), and generate the queue. Then open the **当前队列** tab in the wizard and scan each registration QR with the Feishu account that should own the applications (or use **单个创建 → 已有 App ID / App Secret 手动创建** if you already created the Feishu apps). The registration uses the same SDK preset and permission policy as Codex Bots.

Each Bot has a workspace. All Antigravity Bots share `antigravity-home`, `antigravity-tools` and `antigravity-shared-sessions` under the desktop data root. A new chat starts a separate session. Existing selections survive restarts. Use `/list` to browse accessible history and `/switch` or `/resume` with an index or ID to continue another Bot's session. The original workspace and native session ID remain unchanged. A cross-process lease prevents two Bots from executing the same session simultaneously.

## Official accounts

On Windows, `--gemini-dir` does **not** isolate official authentication: the native CLI uses the shared Windows Credential Manager entry `gemini:antigravity`. The client saves opaque snapshots encrypted with Electron safeStorage. Snapshot data is never hydrated into environment variables or used to call private model endpoints.

Use **渠道与账号 → Antigravity** to save the current login with an alias. To add another login, close the native App/CLI, open the official login window, use the CLI's `/logout` and sign-in flow, close that window, and save another alias. Switching is manual and requires all Antigravity runs and native clients to be idle/closed. The login window also blocks official Bot runs while login is in progress. There is no automatic quota/account rotation. Other operating systems use their native current login; encrypted account switching in this version is Windows-only.

Official ACP integration reference: https://antigravity.google/docs/ide/extensions/acp/

Native account/plan conditions: https://antigravity.google/docs/faq

## Third-party channels

The native Gemini API path uses `GEMINI_API_KEY` and `GOOGLE_GEMINI_BASE_URL`, plus an explicit `modelProvider: "gemini"` in native settings. Each API channel has a separate `antigravity-api-CHANNEL_ID` application-data directory to prevent fallback to the shared official login or concurrent settings conflicts. Endpoints must implement Gemini GenerateContent streaming. Save verifies the native model directory and a real streamed generation before storing the key. Keys are encrypted separately under `antigravity-provider-credentials` and loaded by idle Bot restarts.

Only IDs accepted by the current CLI's native model directory are selectable. OpenAI Responses/Chat Completions and Anthropic Messages endpoints cannot be substituted for Gemini endpoints. The CLI may call auxiliary Gemini models as well as the selected model; the channel must support those calls. An existing native session stays bound to its source channel. Create `/new` before switching it to a different channel.

## Commands and tools

Bridge commands: `/help`, `/new`, `/reset`, `/list`, `/sessions`, `/switch`, `/rename`, `/delete`, `/confirm`, `/status`, `/now`, `/how`, `/context`, `/provider`, `/model`, `/effort`, `/mode`, `/approve`, `/deny`, `/stop`, `/stopall`, `/queue`, `/clearqueue`, `/clearqueueall`.

Native skills, `/compact` and `/goal` travel through the regular task queue. In [v0.10.76](../apps/desktop/docs/release-0.10.76.md), `/btw` forks a managed session when possible. It follows [the CLI behavior](https://antigravity.google/docs/cli/commands/btw/) with one question per fork, existing tool settings, and no interactive permission prompts. The question defaults to reading. Explicit edits can affect the shared workspace. Desktop conversations supply recent text. `/plan` uses a separate reader profile. `/mode plan` still sets the persistent mode. `/fork` calls `session/fork` on supported managed sessions. For desktop conversations use `/fork summary`. `/usage` queries official quota when available. `/context` reads native usage events. The CLI checks model and effort values. `/provider save` and `/model save` set defaults and `clear` removes the corresponding session overrides.

In v0.10.84, use **继续插问** on a specific reply to carry its earlier questions and selected attachments into a separate request. A fresh `/btw` starts independently. Use `/btw clear` to clear the temporary follow-up history. For owner-only `/btw` and `/plan` in another workspace, Bridge includes the managed attachment directory and checks the actual selected paths and file metadata. In `default` and `accept-edits` modes the additional read grant covers only the current selection. Attachments do not grant approval for writes or command execution. See [attachment handling](configuration-and-security.md#附件选择和会话边界v01084).

In v0.10.85, attachment-only posts wait for user input. Mixed posts include the current selection. ACP receives images as image blocks and other files as local resource links. Decode file URIs before comparing names containing spaces or Chinese characters. A video preview does not count as another image.

`/delete` previews managed records before confirmation. Native desktop conversations are only unlinked from Bridge. Workspace files remain in place.

Shared MCP configuration supports stdio, HTTP and SSE. Environment references are resolved before ACP initialization. Shared Skills use `.agents/skills` directory links. The per-turn `feishu_bridge` MCP exposes the current conversation and authorized local-file delivery. Codex-specific embedded tools and Skills that depend on those tools still need adaptation. Lark user-resource actions require separate user login.

Native context capacity and compaction are controlled by Antigravity. The verified CLI 1.5.14 reported a 1,048,576-token window; no Codex or Claude threshold is imposed.

## Verification

`npm run check` and `npm --prefix apps/desktop run check` include protocol, permission, stop/start, account/secret, factory and shared-session regression tests. Native smoke tests are explicit opt-ins:

```powershell
$env:ANTIGRAVITY_CLI_BIN = 'C:\path\to\agy.exe'
node scripts/smoke-antigravity.mjs C:\path\to\test-output
node scripts/smoke-antigravity-provider.mjs C:\path\to\test-output
```

The first uses the current official account to verify an MCP invocation, native session continuation and cancellation. The second uses a local fake-key Gemini server to verify actual native HTTP routing and SSE parsing; it does not prove compatibility with an arbitrary third-party service.
