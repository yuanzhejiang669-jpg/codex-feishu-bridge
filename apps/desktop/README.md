# 飞桥 FeiBridge Desktop

## [0.10.104](docs/release-0.10.104.md) · Separate owner consent for Antigravity planning

Use the Bot drawer to enable full execution during owner planning. A plan can then run commands and modify files before confirmation. Existing settings, passive previews and registration queues gain no new grants. The ACP adapter also preserves original file locations and checks the measured media limits on agy 1.6.6.

## [0.10.103](docs/release-0.10.103.md) · Execution settings across upgrades

Choose the Codex sandbox and approval policy independently in Bot Center. You can also select Bots across all three engines and confirm full execution for those Bots. The System page offers a separate opt-in preset for future creations. Existing Bots and pending registrations keep their settings. Windows recovery isolates abandoned shared-session locks before cleanup. Compare the saved choice with the latest main-session report. Antigravity can confirm its launch flag without proving an effective grant.

## [0.10.101](docs/release-0.10.101.md) · Side questions during a running task

When the main task is making a report, use a side question to discuss a figure. A new fork receives the visible side action separately from the question. Continue from its answer to stay on that branch. Codex and Antigravity retain the owner's existing grants. Tools can affect shared files. Claude side questions remain tool-free.

Desktop bundles Node 24.24.0 and Lark CLI 1.0.102. The local comparison used separately installed Codex 0.180.0, Claude Code 2.1.358 and Antigravity 1.6.6.

## [0.10.100](docs/release-0.10.100.md) · Forwarded replies

Open a task input, forward one or more replies from this Bot or another Bot, review the selected text and images, then submit your instruction. The receiver keeps its own model, permissions and session. The bundled engine handles delivery. No additional model, permission or tool setting is required.

## [0.10.99](docs/release-0.10.99.md) · Delivery and recovery

This version includes [recovery and transport changes](../../docs/native-reliability-update.md). The UI reports unavailable components separately. A damaged account file or pending queue blocks the affected operations. Other engines can still show their state. Provider synchronization compares nested values. Drafts and log scroll position survive background progress updates. A failed update check retains the previously downloaded artifact for the usual installation checks.

After changes to the renderer, run `node scripts/smoke-desktop-drafts.mjs` from the repository root using an installed Chromium browser. This exercises the renderer with synthetic IPC. Test installed-client recovery separately.

MCP diagnostics report each engine separately. A configured URL has not been tested remotely. The migration assistant skips disabled entries and settings that lack an equivalent in the target. See [MCP configuration and access](../../docs/configuration-and-security.md#跨引擎-mcp-与项目权限).

**Prefer the engine’s native behavior.** The desktop client manages local Bots and credentials. Bridge routes each request to the selected session and shows progress and results in Feishu. The [integration guide](../../docs/architecture.md#native-integration) explains which actions use a native interface, which need an adapter, and which run locally in Bridge.

[v0.10.96](docs/release-0.10.96.md) adds a single Antigravity option named **均完全执行**. Selecting it grants native full execution for the main turn, steering and the verified owner's private side questions, including follow-ups. Those processes share the workspace and can change files directly. Existing main-only grants and previously saved queues keep their scope. A private `/mode default` restores interactive approval for subsequent turns.

In [v0.10.95](docs/release-0.10.95.md), a live side conversation accepts new input on the same branch. Start a new side question for more recent main-session context. Normal parameter receipts stay hidden unless card diagnostics are enabled. Plans, revisions, and confirmations still use the same primary native session. See [planning, approvals and recovery](../../docs/native-input-contract.md).

Follow the [seven maintenance principles](../../docs/audit-and-upgrade-checklist.md#core-principles) when changing a control. Check the target session, permissions and attachments before comparing speed. [Measure delivery](../../docs/audit-and-upgrade-checklist.md#latency-checks) through the moment text appears on the device. An API acknowledgement alone cannot establish that time.

The [earlier local builds](docs/unreleased-native-parity.md) separate user preferences, native acknowledgments and provider observations. Preserve explicit sandbox, channel and approval settings. Run [the native checks](../../docs/native-regression-guide.md) separately from the desktop build. Staging the engine does not upgrade an installed Bot.

The **[v0.10.90 release notes](docs/release-0.10.90.md)** explain model selection, one-time Antigravity approvals and Codex turn status. The direct launcher respects explicit sandbox and MCP settings.

The **[v0.10.89 release notes](docs/release-0.10.89.md)** cover native file delivery across message, steer, side and plan inputs. Bridge leaves reading to the CLI and its authorized tools. The attachment receipt distinguishes native content, references and local paths. See the [protocol checks](../../docs/native-capability-matrix.md#attachment-evidence).

The **[v0.10.88 release notes](docs/release-0.10.88.md)** explain how to continue a native side conversation with only the new attachments. The input card tells you when a separate branch will resubmit selected files. Tool steps use events from that request and respect the final steps setting.

The **[v0.10.87 release notes](docs/release-0.10.87.md)** explain how Codex uses audio-capable models, how Claude Code handles quoted text-file references, and how Antigravity distinguishes pictures from audio and video containers. The attachment summary shows what Bridge handed to the native client. Check the task status separately.

The **[v0.10.86 release notes](docs/release-0.10.86.md)** cover concurrent side questions in an owner's private chat. Each request has its own progress card, cancellation and follow-up history. The configured idle timeout applies to these requests. Native account limits and permissions still apply.

See the [command and input matrix](../../docs/native-capability-matrix.md) for the 42 command names across all three engines. Verified private uploads use native PDF blocks in Claude Code and capability-dependent PDF, audio and video blocks in Antigravity. File paths, client acceptance and actual provider support are tracked separately.

The **[v0.10.85 release notes](docs/release-0.10.85.md)** explain how file-only messages wait for a question and mixed posts submit the selected pictures, documents and text together. Side requests prefer to update their original progress card. This release includes the v0.10.84 local preview changes.

The **[v0.10.84 release notes](docs/release-0.10.84.md)** cover independent first sessions across all three engines, protection for Codex fork history, verbatim private owner prompts, attachment selection for goals and follow-ups, local document text extraction, scheduling with verified files and delivery receipts. Use the chat composer for text longer than the 1,000-character Feishu card limit. See [input limits and delivery status](../../docs/configuration-and-security.md#输入长度与送达状态) for native CLI behavior.

The **[v0.10.83 release notes](docs/release-0.10.83.md)** cover continuous `/goal` live progress cards, structured failure diagnostics and native `/recap`, Antigravity `/plan` read-only permission fixes, and card/event-bus resilience improvements.

The **[v0.10.82 release notes](docs/release-0.10.82.md)** cover early clicks on attachment lists and follow-ups. When a card is visible before its delivery acknowledgement returns, the client briefly waits for the matching receipt. A failed or stale selection cannot authorize a concurrent form submission.

The **[v0.10.81 release notes](docs/release-0.10.81.md)** cover faster updates to files, progress and results in Feishu. The client can update its own cards through the existing bot connection. Profiles without direct delivery continue to use Lark CLI. Forms retain partial upload failures after the ordinary receipt arrives and identify grouped messages while files are still loading.

The **[v0.10.80 release notes](docs/release-0.10.80.md)** explain immediate retries after a rejected submission. You can remove a failed upload, submit the same form again, or page through the file list without waiting three seconds. A successful submission remains single-use.

The **[v0.10.79 release notes](docs/release-0.10.79.md)** cover file selection and overlapping requests. In a private owner chat, send the files separately, check the list, then send instructions. Use `/queue files` to reopen the ordinary attachment list. Removing a selection keeps the original file and Feishu message. Each conversation keeps its own pending files.

The **[v0.10.78 release notes](docs/release-0.10.78.md)** describe progress in private Feishu chats. Side questions, plans, recaps, reviews and explanations show elapsed time and the latest activity reported by the selected engine. A slow progress update cannot overwrite a finished answer.

The **[v0.10.77 release notes](docs/release-0.10.77.md)** cover the new attachment list, removing a file before submission, and native Codex review of the displayed patch. Upload files in chat, then submit the form or send the request in chat. The desktop update preserves existing Bot settings and CLI installations.

The [v0.10.76 release notes](docs/release-0.10.76.md) explain how side questions inherit context on each engine.

The **[v0.10.75 release notes](docs/release-0.10.75.md)** cover one-time chat input, queue management, automatic local titles and priority delivery of the first answer text. The [v0.10.74 notes](docs/release-0.10.74.md) describe planning, independent questions, goals, branches, quota reporting and code review. Windows and Linux bundle Lark CLI 1.0.101. The three agent CLIs are installed separately.

The **[v0.10.73 release notes](docs/release-0.10.73.md)** describe the new desktop identity and the owner-only empty-cache command for all three engines. The existing Codex Feishu Bridge installation and Bot data remain in place.

The integrated three-engine desktop console manages **Codex CLI**, **Claude Code CLI**, and **Antigravity CLI (ACP)** Bots, provider credentials, shared MCP/Skills libraries, Android wireless ADB control, and optional encrypted Feishu Direct HTTPS API acceleration.

See the [dual-engine guide](docs/dual-engine.md) and the [tiered audit & upgrade checklist](../../docs/audit-and-upgrade-checklist.md).

The **[v0.10.72 release notes](docs/release-0.10.72.md)** cover native archive after a successful provider change, local desktop catalog verification, compressed transcripts, and optional checks for empty managed caches.

The **[v0.10.71 release notes](docs/release-0.10.71.md)** cover safe file replacement, reload queues, and ambiguous session IDs.

The **[v0.10.70 release notes](docs/release-0.10.70.md)** cover deletion across provider changes, cleanup of previously deleted records, and Codex sidebar titles.

See also the release notes for [v0.10.68](docs/release-0.10.68.md), [v0.10.67](docs/release-0.10.67.md), [v0.10.66](docs/release-0.10.66.md), [v0.10.65](docs/release-0.10.65.md), [v0.10.64](docs/release-0.10.64.md), [v0.10.63](docs/release-0.10.63.md), [v0.10.62](docs/release-0.10.62.md), [v0.10.61](docs/release-0.10.61.md), [v0.10.60](docs/release-0.10.60.md), [v0.10.59](docs/release-0.10.59.md), and [v0.10.50–v0.10.58](docs/release-0.10.58.md).

The v0.10.85 release targets Windows and Ubuntu x64. The packaged app is the recommended installation. Root-level PowerShell scripts and the web control panel remain available for advanced use.

## User workflow

An unavailable account stays visible. A missing channel, a failed probe and an empty model list have separate outcomes. On switching Bots the drawer discards late log and health replies. Inspect the full list of referenced Bots, isolated configurations and proxy changes before confirming global channel removal. Refresh the preview if a file or the target list changes. The desktop preserves the key in this action.

1. Download the installer for your platform from the [latest stable GitHub release](https://github.com/yuanzhejiang669-jpg/codex-feishu-bridge/releases/latest).
2. Launch **飞桥** (FeiBridge) from the normal OS application entry.
3. Confirm runtime compatibility on the System page.
4. Create a Bot with existing Feishu credentials or in-client QR registration, or adopt a compatible legacy Bot.
5. Configure Providers and selectively migrate MCP servers and Skills into isolated Codex Homes.

The application supports native login startup and close-to-tray behavior. A terminal process does not need to remain open. On Windows and installed Ubuntu x64 DEB clients, the System page can check, download, verify, and install matching GitHub Releases while protecting active tasks, then restore previously enabled managed Bots. Ubuntu installation uses a normal PolicyKit administrator prompt and does not require permanent passwordless sudo.

Windows releases are currently unsigned and may trigger SmartScreen. macOS test releases are unsigned and unnotarized, so Gatekeeper may require explicit user approval. Ubuntu publishes an x64 `.deb`; the first installation uses `sudo apt install ./Codex-Feishu-Bridge-<version>-linux-amd64.deb`, and later versions can be installed from the System page after SHA-256 verification. macOS in-app installation remains disabled until packages have formal Developer ID signing and notarization.

## Current capabilities

- Read-only Codex, Bridge, workspace, MCP, and Skills discovery.
- Client-managed Bot creation with existing Feishu credentials or QR registration.
- Legacy Bot adoption with active-run protection and old-watchdog handoff.
- Shared or isolated Codex Home selection and workspace factory queues.
- OpenAI login, third-party Responses Providers, and Chat Completions Providers through the bundled mimo2codex adapter.
- Minimal real Provider validation, model and reasoning selection, and protected whole-space source switching.
- Windows DPAPI, macOS Keychain, and Linux Secret Service-backed Provider credential encryption. Linux refuses Electron's insecure `basic_text` fallback.
- Selective MCP and Skills source/target preview and migration.
- Bundled Node.js, lark-cli, and version-matched Bridge engine.
- Optional **Feishu Direct HTTPS API acceleration**: online-verified per-Bot `App Secret` stored encrypted via OS `safeStorage` (`managed-bots/<name>/lark-secret.bin`, never plaintext and never touching `lark-cli`'s private keychain), automatically enabled for newly registered Bots and one-click configurable in the Bot drawer; scrubbed from child process `process.env` immediately after Bridge initialization.
- Unified pending-reload lifecycle across Codex, Claude, and Antigravity (`stoppedByUpdate` crash/restart-failure recovery, automatic cleanup on manual start/stop/restart/removal, and accurate Overview alerts separating failed retries, busy Bots, and queued background reloads).
- Built-in **Android Phone Control** tab under Capabilities (`codex_android_control` MIT MCP with wireless ADB pairing, saved endpoint auto-reconnect, one-click persistent `5555`/Tailscale setup, and three-engine registration).
- Unified direct no-window Bot spawning on Windows/macOS/Linux (zero extra PowerShell/`conhost.exe` console hosts), bounded-concurrency cold-start auto-start bootstrap (concurrency 8) and batch restart (concurrency 6), cached runtime probes, active-run-aware full tray quit (plus an explicit UI-only quit option), login startup, optional tray renderer release to save memory, and rate-limited crash recovery.
- Whitelisted safe cache inspection and cleanup in the System view (updater and temp runtime caches only; never touches Bot configs, credentials, sessions, workspaces, or browser profiles).
- Deduplicated packaging that ships `node` and `lark-cli` only under `resources/tools/` (verified by release checks).
- GitHub Release checks, background download, active-task installation guard, and post-upgrade Bot restoration.
- Versioned desktop data Schema with atomic migration and rollback.
- Feishu permission guidance and per-Bot user OAuth verification.
- System compatibility checks for Bridge protocol, Node.js, lark-cli, Codex runtime, Provider, data Schema, and runtime isolation.
- Transactional writes, inline-secret blocking, and failure rollback.

## Development

This subproject is isolated from existing Bridge runtime data. Development and packaged smoke tests must not adopt, restart, or reconfigure existing Bots.

```powershell
npm install
npm run check
npm run pack
npm run smoke:packaged-engine
npm run dist:win
npm run dist:mac
npm run dist:linux
```

Build output is generated under:

```text
apps\desktop\out
```

## Documentation

```text
apps\desktop\docs\implementation-plan.md
apps\desktop\docs\execution-log.md
apps\desktop\docs\release-process.md
```
