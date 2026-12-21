# Codex Feishu Bridge Project Rules

## Native capability parity

For an authenticated owner in a private chat, preserve the capabilities and input accepted by the selected native interface. Do not add arbitrary content, count, time, size or tool restrictions. Respect the owner's explicit configuration, identity and group boundaries, native approvals, destructive-action confirmations and single-writer rules. When the platform or interface cannot accept an input, report the source, what was actually delivered and any lossless option. Keep presentation limits separate from the submitted payload.

Before changing routing or supported inputs, compare the [native capability matrix](docs/native-capability-matrix.md) with the installed clients. Update it and its regression tests when behavior changes. Report command routing, native payloads, live provider results and device tests separately. A complete command inventory does not prove complete feature parity.

For each selected attachment, preserve the best input supported by the active client, interface, model and provider within the user's authorization. Follow the [attachment delivery checks](docs/audit-and-upgrade-checklist.md#attachment-delivery). Distinguish original bytes, converted media, extracted text and path references. A successful turn alone cannot prove that the model received or understood any file. Recheck delivery when routing or model capabilities change.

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
