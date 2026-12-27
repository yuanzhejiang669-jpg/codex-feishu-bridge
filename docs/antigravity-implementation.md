# Antigravity implementation and validation

## Owner dialog grants (2026-12-25)

The explicit setting pairs `permissionMode: "always-proceed"` with `fullAccessScope: "owner-dialogs"`. Only the process option controls this grant. Do not pass it as an ACP mode ID or manufacture an approval response. Revalidate the owner, target and selected scope before submitting a side prompt. Compare permission requests, actual file changes and session IDs as described in the [verification matrix](native-capability-matrix.md).

## Current protocol verification (2026-12-24)

An ordinary turn or plan may return ACP end_turn while its summary still reports running. The background owner keeps both leases. Before handing back the session, the Bridge briefly rechecks that same native session. Two explicit idle samples with no outstanding tools or new activity can return it to normal handling. Otherwise the normal background poll continues. Pending approvals prevent an idle transition. A late request still respects the plan's selected uploads.

On Windows, the managed upload directory may have an 8.3 spelling. Match its verified long prefix while retaining the exact selection, link and fingerprint checks. A different file, a junction or a native approval request still requires the original policy. See H84-16.

Version 0.10.100 targets ACP v1 as observed in agy 1.6.4 on 2026-12-27. The [forwarding checks](../apps/desktop/docs/release-0.10.100.md) cover selected card text, images, and visible chart data on the receiving side. Recheck the [current matrix](native-capability-matrix.md) after a CLI upgrade. Body and session evidence come from separate experiments. The 1.5.14 notes below describe an earlier deployment and cannot verify the current installed account, quota, command set or tools.

The 1.6.3 and 1.6.4 ACP main requests retained 41 linked paths out of 81 selected uploads. A separate `attachmentPaths` block for the 40 verified inline originals preserved all 81 locations in the main request. No second blob is sent. Recheck with the same files after a CLI upgrade. Auxiliary requests may be incomplete.

## Historical plan

1. Verify installed native CLI capabilities, account-storage scope and supported third-party protocol.
2. Implement ACP transport, native sessions, tool permissions, cancellation and context reporting.
3. Add manual encrypted account snapshots, Gemini API channel validation and separate native settings directories.
4. Integrate five-Bot creation, shared sessions, shared MCP/Skills and desktop controls.
5. Run regression, native integration, desktop rendering and release-package verification.
6. Register the five Feishu applications with the intended owner, verify real message events, and upgrade only idle affected runtimes.

## Prior execution

- Native CLI 1.5.14 advertised protocol version 1, session load/list support, permission requests and a 1,048,576-token context window.
- A real official session invoked the Feishu conversation MCP, was closed and resumed by a new native process, recalled the original tool result, and accepted cancellation.
- A fake-key local Gemini endpoint received the native CLI's actual main and auxiliary `streamGenerateContent` requests; the client parsed SSE output successfully.
- API channels explicitly require native `modelProvider: "gemini"` settings. API keys in environment variables alone are insufficient and can leave official-account mode selected. The regression suite covers separate channel directories and rejects an official directory configured in API mode.
- Unit and process tests cover startup cancellation, permission settlement, UTF-8 streaming, secret redaction, shared-session locking/deletion, account leases and idle reloads, five-entry factory routing, direct Windows start/stop, and existing Codex/Claude behavior.
- Desktop capture verifies Antigravity account/channel/tool sections, five-Bot default and password inputs without startup errors.

## Delivery boundaries

Prepared entries are not registered Feishu applications. Native smoke results do not verify production Feishu delivery. Application QR registration, any requested Lark user login, idle installation and affected-device synchronization must be verified and recorded separately in the deployment report. A running conversation Bot must not be killed for upgrade.
