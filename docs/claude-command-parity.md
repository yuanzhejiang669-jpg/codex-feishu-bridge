# Claude / Codex Bot command parity

The shared Bridge handles message and attachment ingress, queues, stop controls,
cards, formula rendering, error reporting and file delivery for both engines.
Managed Claude Bots share a catalog while keeping per-Bot current selections.
Native records remain in their original Claude Home and resume in the original
workspace. See [shared sessions](claude-shared-sessions.md).

| Operation | Claude command | Scope / implementation |
| --- | --- | --- |
| Help and status | `/help`, `/status`, `/now`, `/how`, `/context` | Claude-specific metadata; queue uses shared controller |
| Sessions | `/new`, `/list`, `/sessions`, `/switch`, `/rename`, `/reset` | Shared managed-Bot catalog; per-Bot current selection; list indices use the last displayed snapshot |
| Delete | `/delete`, `/del`, `/rm`, `/confirm delete` | Confirmed global deletion; exact native files in the original Home; tombstones prevent stale imports |
| Queue / stop | `/stop`, `/stop queue`, `/stop all`, `/stopall`, `/queue`, `/clearqueue`, `/clearqueueall` | Same Bridge implementation as Codex |
| Provider | `/provider`, `list`, `shortcuts`, `<id> [--model <id> [effort]]`, `save <id>`, `clear` | Shared catalog. A session override stays local. Explicit channel save sets the Claude engine default |
| Model | `/model`, `list`, `capability`, `test <id>`, `<id> [effort]`, `effort <level>`, `reasoning <level>`, `save`, `clear` | Model list refreshes `/v1/models`; test uses a nonpersistent native CLI session |
| Effort alias | `/effort <level>` | Prefer the current model’s advertised levels. With no live evidence the verified CLI spelling set is low, medium, high, xhigh and max. Service-side effect remains unverified |
| Manual compact | `/compact [focus]` | Native CLI command; success requires `compact_boundary`, not merely a successful result |
| Running input | `/steer <text>` | Same native process/session, streaming input with `priority: next`; wait for all answered input UUIDs before closing |
| Side questions | `/btw <question>`, `/side <question>` | [Separate request without tool access](#claude-side-questions). The main task continues. |
| Approval | `/approve <code> [answer]`, `/deny <code>` | The original private owner answers a live request. The 16-digit hexadecimal code belongs to one request only |
| Native skills | `/<skill-name> [arguments]` | Normal queue; explicit command dispatch, not verbatim text |

Ordinary text uses `client_composed: true`. A verified final native file mention enables CLI reference processing. The owner message remains a separate block.
Explicit native slash commands use `client_composed: false` so the CLI dispatches
them. Sending `/compact` as verbatim text does not invoke native compaction.

An explicit `/model save` sets defaults for the current Claude channel. Saving an effort does not refresh the model or provider timestamp. The settings writer preserves existing fields, including the
compaction policy and unrelated settings. Current-session overrides are stored
automatically without `save`. `/model save effort` saves only effort, not a
temporary model selection. Configured compaction window is displayed separately
from the model's unreported context capacity.

Since v0.10.74, Claude Code handles `/goal` in its stream-json session. Send `/stop`
to interrupt a running turn and `/goal clear` to clear the native goal.
In owner DMs, `/fast` also goes to Claude Code. In an isolated 2.1.352 stream-json probe, `off` was accepted while `on` returned an Agent SDK availability error. The native reply determines whether the command took effect. No Codex service tier is applied.

The [task controls](../apps/desktop/docs/release-0.10.74.md) include `/plan`,
`/btw`, `/diff` and `/usage`. The first prompt in a new Claude branch uses
`--resume <source> --fork-session --session-id <new>`. Retain the original until
that first turn succeeds. Changes to files in the shared workspace affect both.

<a name="claude-side-questions"></a>

## Claude side questions

From 0.10.101, the first request forked from the parent carries the visible action `【临时插问｜主会话仅供参考】` in a separate text block. A live follow-up sends only the new input and selected additions. The operation label appears in the form and `/help`. It has no effect on tool authorization.

**Native behavior.** [Claude Code’s `/btw`](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw) can use context already available to the conversation, including prior tool results. It cannot call tools, even when the main task has full access. Ask “Why did the last test fail?” if the output is already in context. To run the test again, use the main conversation.

**Feishu integration.** The current `stream-json` interface does not expose the interactive terminal overlay. The [Claude runner](../src/claude/bridge-runner.mjs) starts a separate request with the selected model and provider. When a compatible native record is available, the [CLI client](../src/claude/cli-client.mjs) uses [`--resume <source> --fork-session --no-session-persistence`](https://code.claude.com/docs/en/cli-reference). When parent context is unavailable, the result explains the gap. Bridge does not copy stored main-chat text into a side question. It passes `--tools ""` and an empty, strict MCP configuration to preserve the tool boundary.

**Concurrent requests.** Each question uses a separate transient client. Siblings can finish in either order. Follow a particular answer from its own card. With several active questions, `/btw cancel` lists their IDs and `/btw cancel <id>` stops only the selected one. Each request counts toward the active provider’s usage.

**Text files.** Candidate references are quoted native mentions for verified private uploads. Claude Code can expand supported UTF-8 and BOM-marked UTF-16LE samples subject to its own settings. If references are disabled, ambiguous or unsafe, Bridge preserves the original and supplies its location. No text excerpt is produced by Bridge.

**Follow-ups.** Both text-only and attachment-bearing questions can keep their existing non-persistent, tool-free stream for follow-ups. The latest answer advances that stream once. An earlier answer or changed file selection uses a separate request with the selected files. The terminal overlay and this stream-json adapter have different interfaces. Bridge can supply verified owner PDF documents, images and native file mentions with the question and keep the latest answer available for 30 minutes. A fresh question uses up to 20 retained exchanges from the same owner, session and configuration, in completion order. Rebuilding an earlier card uses only the history leading to that answer. These are Bridge adaptations of [the terminal overlay](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw). This window does not reset an active stream. A continued stream uses its own snapshot. Start a new question to include recent changes from the parent. `/btw clear` clears this session’s Bridge memory for side questions. The main conversation stays selected. Bridge passes the original PDF in a [native document block](https://platform.claude.com/docs/en/build-with-claude/pdf-support). File mentions follow image blocks. The CLI decides whether to expand a reference, honoring its opt-out, ignore rules and context budget. Side questions have no tools to open path-only attachments. Use the main session to read those files. See [attachment handling](configuration-and-security.md#附件选择和会话边界v01084).

In v0.10.85 a batch of attachments without a question stays in the open input form or the ordinary chat selection. A mixed post submits its text and selected files together. Claude receives supported pictures as image blocks. The Bridge keeps the existing tool policy for each mode.

**Planning** uses the main stream and the same native UUID. The configured mode is restored after a one-shot plan. Where no mode was configured, the CLI reports its existing mode during initialization before switching. A missing or changed binding cannot grant permission. Native `AskUserQuestion` answers and `ExitPlanMode` approvals are distinct. Allowing the latter can start execution immediately. The Bridge does not add a tool list, a second confirmation, or a replay of the original goal and files. See the [input contract](native-input-contract.md).

## Selection and identity during discovery

When a model or capability lookup spans a channel edit, the command checks the current session, provider and effective choices again. The catalog writer also checks the identity under the shared catalog lock. A late reply cannot populate a replacement channel with the same ID. A slow lookup on one channel may finish after a status request or another channel's response. Saved suggestions remain labeled if a live lookup fails.

The desktop returns availability and account metadata to the renderer. The credential stays in the main process and the selected native CLI environment. In the local audit, the 2.1.346, 2.1.352 and 2.1.355 binaries completed normal and mid-turn image sequences against a synthetic local endpoint. This does not validate live account entitlements.

## Verification

The [regression guide](native-regression-guide.md) distinguishes real CLI loopback from live service evidence. The 2.1.355 main and steer probes use an isolated Home and a local simulated
Anthropic endpoint. They compare the current message, media and available tools.
Live cloud coverage is separate. The normal repository check includes
command scope, default persistence, original-session preservation and queue
fallback tests.
