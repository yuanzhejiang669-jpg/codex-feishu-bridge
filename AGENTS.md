# Codex Feishu Bridge Project Rules

## Highest design priority — native CLI parity

P0 applies to every code path, document, test and future feature. Preserve owner intent, user settings, native capabilities, native limits and actual grants. The Bridge owns authentication, routing, exact transport, protocol adaptation, reliable delivery and evidence-based display. Leave interpretation, task planning, tool selection, content conversion and context decisions to the selected native Agent.

**P0 — Preserve each owner's execution settings.** Check every managed Bot, including offline Bots and pending registrations, before and after upgrades, migrations, recovery and restarts. Preserve explicit grants and restrictions in both directions. Keep Codex sandbox and approval independent. Only an explicit selection may change a Bot or the defaults for future creations. Leave missing fields inherited. Never apply a new default retroactively. Check the actual launch and the native reply on both fresh and resumed sessions. Flag any mismatch without replaying input or answering an approval. Never infer a grant from a running process. Run H102-01 through H102-04 and the native permission regressions before release.

Before edits, record the local version, binary and protocol. Separate model, vendor API, CLI, protocol, Bridge and Feishu evidence. Never add Bridge-authored role, behavior, tool or output instructions to any user entry point, including plans, revisions, answers, confirmations, recaps, reviews and comments. Use the native protocol to select a mode. Where a shortcut needs an explicit action, use the action the user can inspect. Keep transport metadata, approval controls and presentation separate. For a side branch with no reusable cursor, isolate the selected visible exchanges from the new user's literal text and verify the two blocks with the installed CLI. Never grant extra access or reproduce a TUI policy as a hidden instruction. Test tools, approvals, data protection and single-writer isolation independently.

Follow the [comparison procedure](docs/native-regression-guide.md). For every limit record its origin (A–H), evidence, explicit user setting, necessity, lossless alternatives and regression test. Record unknowns as unverified. Run `npm run check:native` and `npm run smoke:native-inputs` when upgrading a CLI or changing input or permissions, in addition to relevant tests. Failed delivery must never trigger another model turn.

The [input and plan contract](docs/native-input-contract.md) is part of P0. Compare decoded input with the original, including whitespace and separate fields. Check the executable arguments, mode acknowledgement, approval requests, tool set and actual side effects independently. Never convert ordinary JSON or visible prose into an approval or a question. A new limit must document its A–H category, primary evidence, user choice, necessity, alternatives and regression. Compare real CLI and simulated service results separately from real accounts and Feishu delivery. Run H92–H94 and H96 and the historical safeguards on every affected change.

Antigravity's process switch covers owner side questions only after an explicit owner-dialog grant. Preserve older main-only grants, including pending factory queues. Keep plan and preview processes separate. Owner planning may use its own explicit `ownerPlanExecution` grant only with a current owner-dialog grant and a verified owner DM. Never derive it from a general permission mode, a queue, a preset or an old grant. Keep ACP in `plan`, show the pre-confirmation write risk and recheck revocation. Passive previews never inherit this grant. Never convert a native permission request into an automatic response. Verify the actual command, side effect and request count on an isolated workspace.

A live side conversation owns its native context. Send only the new input and newly selected attachments when continuing a verified branch. The Claude overlay window controls replay into another branch. It must never force a running stream to close. Missing parent history must be visible to the owner and must not silently copy local chat text. Keep model receipts quiet unless settings differ, a real warning exists or the owner enables card diagnostics. Count concurrent requests, verified deliveries and actual tool effects separately.

For side questions, distinguish a terminal's own side mode from a protocol fork. When starting a fork from the main conversation, send the exact visible side action once in its own block before the literal question. Do not infer intent from the question, copy a terminal policy or narrow an existing tool grant. Verify H101 with the parent still running, a follow-up, a separate explicit file request and the next parent turn. Shared files can change even when the two histories are isolated.

A plan, its revisions, native replies and any approved execution belong to the same primary native session. Use the primary runner and its single-writer slot. No plan may reach a side adapter, be rebuilt from visible history or silently fall back to ordinary execution. The permission mode and sandbox are independent. Match the owner, latest draft, target and original files, then submit only the visible one-use action. Never turn a confirmation into a replayable retry. Preserve the CLI's approval requests. Run `npm run smoke:native-plans` in addition to the CLI shape and input checks. Record the actual provider and Feishu test boundaries.

Bridge connects Feishu to the selected CLI, routes authorized input to the right session and displays the events that CLI returns. Apply this principle to all modes, including follow-ups, plan revisions, answers, queued and scheduled inputs. Preserve both native capabilities and native restrictions. Never infer CLI support from a web app, a desktop UI, a different protocol or a model vendor's general API.

For an authenticated owner in a private chat, preserve the capabilities and input accepted by the selected native interface. Do not add arbitrary content, count, time, size or tool restrictions. Respect the owner's explicit configuration, identity and group boundaries, native approvals, destructive-action confirmations and single-writer rules. When the platform or interface cannot accept an input, report the source, what was actually delivered and any lossless option. Keep presentation limits separate from the submitted payload.

Before changing routing or supported inputs, compare the [native capability matrix](docs/native-capability-matrix.md) with the installed clients. Update it and its regression tests when behavior changes. Report command routing, native payloads, live provider results and device tests separately. A complete command inventory does not prove complete feature parity.

Before changing attachments, compare the installed CLI version, protocol, model, provider, permissions and mode with the same files. Use native input blocks or native file references when supported. Otherwise retain the original path and let the Agent decide how to read it with its existing tools. Report when the mode has no such tools. Bridge may validate ownership, file identity, type and transport integrity. It must not extract or inject file text, summarize, transcribe, OCR, transcode or grant extra tools. User-requested content processing belongs to the Agent.

Follow the [attachment delivery checks](docs/audit-and-upgrade-checklist.md#attachment-delivery) on every release. Test original bytes, native conversions, CLI-expanded references and paths separately. Fail if Bridge adds a second representation of the file body to prompt text. A completed answer alone cannot establish upstream delivery or understanding.

Treat a model list, a saved preference, native acceptance and observed service use as separate evidence. Test stale and empty replies, including switching identities during a pending request. Follow the [evidence checks](docs/native-regression-guide.md) before claiming a successful run or upgrade.

Treat a forwarded card as reference material. Verify the selected message, chat and sender. Preserve visible answer text, table values, plotted data and referenced images in order. Keep Bridge panels, hidden fields and callback values out of native input. An open input owns both text-only and mixed forwards until explicit submission or cancellation. Verify that the new request stays literal, the references are separate, and no second request reaches the ordinary queue. Never fetch unselected messages or local paths to reconstruct missing pieces. Run H85-03, W02 and the forward transport case.

## Native transport regression

Follow [the local verification guide](docs/native-regression-guide.md) when changing input routing, persistence, recovery, native permissions or Feishu delivery. Exercise the affected cases with `npm run smoke:bridge-transport` and the installed binaries. Record unavailable binaries or services as unverified. Never substitute a real Bot, production account, workspace or credentials into the fixture.

Trace the original event, validated sender, files selected for this action, native request, acknowledgement, terminal event and final delivery separately. A late or ambiguous delivery must not cause native replay. Count transport calls, agent tool calls and visible card updates independently. Test pre-submission storage failures and post-acceptance observation failures separately. Treat a warning in the answer as text unless independent evidence identifies an error. Keep historical version measurements dated.

## Global Audit And Upgrade Checklist

Whenever the user asks to inspect/audit this client for bugs, check stability, or plan/execute an upgrade, **read and follow [`docs/audit-and-upgrade-checklist.md`](docs/audit-and-upgrade-checklist.md)** layer by layer (`L0` Red Lines -> `L1` Feishu Core Chat -> `L2` Desktop & Cross-Layer Contracts -> `L3` UX/Compatibility/Docs -> `L4` Static Checks, Build, Safe Silent Upgrade & GitHub Sync -> `L5` End-to-End Testing, Long-Term Monitoring, Recovery Drills & Reporting).
- Investigate failures beyond the checklist. Mark unconfirmed reports as unverified. For confirmed defects, add or update checklist entries and regression tests, merging duplicate cases.

## Release And Device Synchronization

By default a Bridge update covers the **current device and the GitHub remote**. “本地和远程同步” means synchronizing the local checkout with `origin/main` and publishing a release when needed. Only operate another device when the user explicitly includes it in this request. Never probe, connect to, update, restart, wait for or request access to an old computer as a routine release step. Past deployment logs do not expand the current scope.

1. Preserve unrelated changes. Commit the tested changes, push to `origin/main` and verify the local and remote commits.
2. For documentation-only changes, verify the documents and finish after source synchronization. No tag, installer, Bot restart or device check is needed.
3. When desktop code or packaged engine content changes, publish the matching stable GitHub Release and verify its assets.
4. On the current device, restart only affected idle script-managed Bots. Upgrade the installed desktop client through the verified Release, preserve persistent data and verify managed-Bot recovery.
5. Compare the release tag, shipped engine and installed version with the tested build. Verify any subsequent documentation-only commits separately from the build.

Before any restart or update installation, inspect `active-runs.json` by its `runs` entries. If the current conversation Bot is active, skip it and arrange one idle restart after the turn instead of killing it.

Do not claim an update is synchronized while any required target above remains only locally built, unpushed, unpublished, uninstalled, or unverified. Record deliberate exceptions explicitly.
