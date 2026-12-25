# Codex + Claude Code CLI

Each Bot has one fixed execution engine. Existing Bot configurations default to Codex; new Claude Bots use the native Claude Code CLI. Feishu transport, attachments, live cards, queues, and file delivery remain shared.

## Configure and create Claude Bots

1. Install Claude Code CLI 2.1.327 or later. The **总览** page displays its detected path and version. `CLAUDE_CLI_BIN` can select another installed native CLI.
2. Under **渠道与账号 → Claude Code**, either sign in with an official Claude account / OAuth token, or add a third-party Provider with a channel ID, Base URL, authentication scheme, API key, model, and effort. Third-party channels must support Anthropic Messages API and model discovery at `/v1/models`. OpenAI-only channels require a separate protocol adapter and are not treated as native Claude channels.
3. Read the model list and optionally test the connection. Saving validates the selected model and protects the key using Electron safeStorage. The JSON catalog stores a credential reference, never the key.
4. Click top-right **+ 新建 Bot**, choose **Claude Code**, switch to **批量空间工厂 (1-16)**, select the account or channel, set count (for example `10`) and starting index, and preview the plan.
5. Generate the persistent queue. In the wizard's **当前队列** tab, scan each Bot's QR code to authorize its Feishu application (or use **单个创建 → 已有 App ID / App Secret 手动创建** if you already have app credentials). A prepared queue is not a registered application. Open **Bot 中心**, run the Bot readiness check, start the Bot, and send a real Feishu message to verify message events.

Each Claude Bot gets `DATA_ROOT/claude-homes/BOT_NAME` and a separate workspace and Feishu profile. Native session UUIDs persist in Bridge sessions and are resumed with `claude --resume`. A compatible warm process can serve subsequent turns. Separate Bots can run independently. Native authentication is supplied to that child process only. Existing Codex homes and settings are not used for Claude authentication.

## Channels and key replacement

Editing a channel with a blank key keeps its protected key. Entering a replacement validates model access before replacing the stored key. Single or multiple Claude Bots can be assigned a saved channel, model and effort. Busy Bots finish their current tasks; a durable queue applies new process credentials when they are idle. Disabled offline Bots stay offline. Native transcripts, shared tools and private homes survive a channel change. Explicit per-session `/provider` and `/model` overrides retain precedence over the Bot default.

The desktop client preserves unset effort and the user’s explicit preference. Verify the chosen CLI, model and channel. Use live capability data where available. A saved request or a startup flag alone does not establish provider behavior. Ordinary messages, additional input and owner questions carry no Bridge behavior prompt. File metadata and native attached content use separate blocks.

## MCP and Skills

The Claude section of **工具与技能** manages `DATA_ROOT/claude-tools/.mcp.json` and `DATA_ROOT/claude-tools/.claude/skills`. Claude loads this shared directory through its native `--add-dir`/`--mcp-config` options, along with each Bot's private MCP configuration and workspace configuration. Changes apply on the next turn.

Selected standard Codex MCP definitions can be converted to Claude JSON. Environment references are preserved. Inline credentials are rejected or skipped. Skills are linked to their existing source directories, so ten Bots do not create ten copies. Same-name target entries are preserved. Skills containing Codex-host-specific tool calls are marked for adaptation; linking such a Skill alone does not make those host tools available in Claude.

Configured tool inventories are separate from actual runtime reports. The **Bot 中心** detail drawer shows the most recent native CLI version, model, MCP connection statuses and observation time for each Claude Bot. Those reports describe the last run, not a permanently connected process.

When enabled and configured, main turns can expose the built-in `feishu_bridge` MCP server. `current_conversation` reads the current chat/profile/workspace metadata; `send_file` delivers a workspace file through the existing Lark CLI as this Bot. The recipient is fixed to the conversation that requested the turn, sends use a stable idempotency key, and success requires a returned Feishu message ID. The tool follows the Bot's native permission mode. Its tool description limits use to requested file delivery. No transport metadata is inserted into the user's own text.

## Conversation controls and limits

Bridge handles `/new`, `/list`, `/sessions`, `/switch`, `/rename`, `/reset`, `/delete`, `/confirm delete`, `/status`, `/context`, `/provider`, `/model`, `/effort`, `/steer`, `/queue`, queue-clearing and stop commands. `/delete` (also `/del` and `/rm`) accepts a Bridge/native session ID, multiple indices or ranges such as `1 2` and `1-3`. It previews the selected session identities; the same sender must confirm the displayed indices within five minutes (or the configured confirmation TTL). Confirmation deletes those exact Bridge bindings and native UUID transcript artifacts in this Bot's private Claude Home, preserving workspace files. Active sessions, changed bindings, shared native identities and unsafe paths are refused. Native skill names and `/compact` travel through an ordinary queued Claude turn. Codex-specific `/goal` and `/fast` commands remain Codex-only.

An unspecified permission mode leaves the native setting in force. Existing explicit modes are preserved. Do not grant a bypass to avoid a prompt. For Claude’s interactive tool-free side semantics, see [the protocol differences](../../../docs/claude-command-parity.md#claude-side-questions).

In owner direct messages, a native pending permission request produces a Feishu request with one-use `/approve TOKEN` and `/deny TOKEN` commands. The reply must come from the requesting user in the same chat. Requests expire after 30 minutes and are cancelled when their turn ends. Stopping uses the native interrupt control with a process-tree fallback.

Context usage comes from native events, and compaction timestamps come from native compact-boundary events. A provider's advertised model window is not assumed to be its real compaction threshold. Until native capacity is available, cards explicitly show that capacity was not supplied.

Local implementation and Windows validation do not constitute a GitHub release or completion of Feishu QR authorizations. Those delivery stages must be reported separately.
