# Codex Feishu Bridge Project Rules

## Highest design priority — native CLI parity

Bridge connects Feishu to the selected CLI, routes authorized input to the right session and displays the events that CLI returns. Apply this principle to all modes, including follow-ups, plan revisions, answers, queued and scheduled inputs. Preserve both native capabilities and native restrictions. Never infer CLI support from a web app, a desktop UI, a different protocol or a model vendor's general API.

For an authenticated owner in a private chat, preserve the capabilities and input accepted by the selected native interface. Do not add arbitrary content, count, time, size or tool restrictions. Respect the owner's explicit configuration, identity and group boundaries, native approvals, destructive-action confirmations and single-writer rules. When the platform or interface cannot accept an input, report the source, what was actually delivered and any lossless option. Keep presentation limits separate from the submitted payload.

Before changing routing or supported inputs, compare the [native capability matrix](docs/native-capability-matrix.md) with the installed clients. Update it and its regression tests when behavior changes. Report command routing, native payloads, live provider results and device tests separately. A complete command inventory does not prove complete feature parity.

Before changing attachments, compare the installed CLI version, protocol, model, provider, permissions and mode with the same files. Use native input blocks or native file references when supported. Otherwise retain the original path and let the Agent decide how to read it with its existing tools. Report when the mode has no such tools. Bridge may validate ownership, file identity, type and transport integrity. It must not extract or inject file text, summarize, transcribe, OCR, transcode or grant extra tools. User-requested content processing belongs to the Agent.

Follow the [attachment delivery checks](docs/audit-and-upgrade-checklist.md#attachment-delivery) on every release. Test original bytes, native conversions, CLI-expanded references and paths separately. Fail if Bridge adds a second representation of the file body to prompt text. A completed answer alone cannot establish upstream delivery or understanding.

## Global Audit And Upgrade Checklist

Whenever the user asks to inspect/audit this client for bugs, check stability, or plan/execute an upgrade, **read and follow [`docs/audit-and-upgrade-checklist.md`](docs/audit-and-upgrade-checklist.md)** layer by layer (`L0` Red Lines -> `L1` Feishu Core Chat -> `L2` Desktop & Cross-Layer Contracts -> `L3` UX/Compatibility/Docs -> `L4` Static Checks, Build, Safe Silent Upgrade & GitHub Sync -> `L5` End-to-End Testing, Long-Term Monitoring, Recovery Drills & Reporting).
- Investigate failures beyond the checklist. Mark unconfirmed reports as unverified. For confirmed defects, add or update checklist entries and regression tests, merging duplicate cases.

## Release And Device Synchronization

A user-requested Bridge or desktop-client update is not complete after local code and tests alone. Unless the user explicitly limits the scope, complete and verify every affected target before reporting success:

1. Commit and push the tested source to `origin/main`.
2. If desktop code or packaged engine content changed, publish the matching stable GitHub Release and verify its assets.
3. Fast-forward the old Windows device repository without overwriting unrelated local changes, run its checks, and restart only idle script-managed Bots that need the new code.
4. Restart only idle affected script-managed Bots on the current Windows device; never interrupt an active run.
5. Upgrade the installed desktop client through the verified Release, preserving persistent client/Bot data, and verify its version and managed-Bot recovery.
6. Confirm current source, `origin/main`, old-device source, GitHub Release, and installed client agree on the intended version or commit.

Before any restart or update installation, inspect `active-runs.json` by its `runs` entries. If the current conversation Bot is active, skip it and arrange one idle restart after the turn instead of killing it.

Do not claim an update is synchronized while any required target above remains only locally built, unpushed, unpublished, uninstalled, or unverified. Record deliberate exceptions explicitly.
