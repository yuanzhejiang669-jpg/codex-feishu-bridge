# Desktop Release Process

## Deployment scope

Follow the [project release rules](../../../AGENTS.md#release-and-device-synchronization). A routine update covers this device and the GitHub remote. Publish and install a verified build when the desktop or packaged engine changes. For a documentation-only update, verify the documents and synchronize the checkout with `origin/main`. Leave the released build, running Bots and other devices untouched. Access another computer only if the user explicitly requests it for this rollout.

## Engine checks before packaging

The desktop release workflow runs a separate Windows engine regression job. It installs the Python MCP package needed by both router suites, installs the locked root dependencies and runs `npm run check`. Keep the Python version and MCP pin aligned with the clean Windows test environment. The CLI protocol check runs when all three CLIs are present. Missing binaries leave an explicit warning. Complete [the native transport checks](../../../docs/native-regression-guide.md) on a workstation with the target binaries and record the evidence before release. Verify the staged engine and package dependencies separately. A local unpacked build proves neither installation nor publication.

For maintenance work, first identify the authorized scope. A source-only check ends with isolated tests and artifact verification. Publishing, installing, restarting active instances or accessing another device requires separate authorization. Verify [CLI contracts and native input comparisons](../../../docs/native-regression-guide.md) with the exact tested versions. Report failed, skipped and unverified evidence separately. A packaging smoke test cannot establish Feishu client behavior.

The current [stable release workflow](../../../.github/workflows/release-desktop.yml) targets Windows and Ubuntu. Linux revision tags have a separate prerelease job. macOS builds require independent verification. Windows artifacts are unsigned unless a certificate is configured. The macOS packaging instructions assume unsigned, unnotarized builds.

## Release contract

Apply only the steps covered by the current authorization. Keep source work, publication and device deployment separate.

1. For an authorized release, align the desktop package and lockfile versions. Update the implementation plan and execution log.
2. Run the root and desktop checks, then the authorized platform builds. The current stable workflow runs `npm run dist:win` and `npm run dist:linux`.
3. For Windows, run `scripts/verify-release.cjs` in the desktop package before distribution. Verify that `resources/tools/lark-cli.exe`, `resources/tools/node.exe` and the engine entry are present and nonempty. Installing dependencies with lifecycle scripts disabled can leave these executables absent even when packaging succeeds.
4. Verify Windows `latest.yml` and NSIS assets and the Ubuntu amd64 package, bundled tools, engine dependencies and checksums. Identify the exact build by commit and hashes.
5. With explicit publication authorization, push the reviewed source and corresponding tag. Verify both stable jobs before confirming the published assets.
6. For separately authorized device upgrades, verify the target, active runs, installed version, persistent data and managed Bot recovery. Never interrupt the Bot carrying the task. Record each device separately. Unavailable devices and untested versions stay unverified.

Windows uses `Codex-Feishu-Bridge-Setup-<version>.exe`. Ubuntu uses `Codex-Feishu-Bridge-<version>-linux-amd64.deb`. Separate macOS builds produce `Codex-Feishu-Bridge-<version>-mac-<arch>.dmg` and `.zip` for `x64` and `arm64`.

## Ubuntu installation and maintenance

- A native Ubuntu release build requires `binutils` (specifically `ar`) in addition to Node.js and npm. Install it with `sudo apt install -y binutils` before `npm run dist:linux`; the package verifier itself still runs after electron-builder creates the `.deb`.
- Install with `sudo apt install ./Codex-Feishu-Bridge-<version>-linux-amd64.deb` so APT resolves GTK, NSS, XDG, and Secret Service dependencies.
- Launch from the desktop application menu. Login startup uses a marked file at `~/.config/autostart/codex-feishu-bridge.desktop` and refuses to overwrite an unrelated entry.
- Provider keys require an available Linux Secret Service backend such as GNOME libsecret; `basic_text` is rejected.
- Persistent client data remains under the user's application-data directory, outside `/opt/Codex Feishu Bridge`.
- Linux automatic in-app update is not enabled; upgrades are explicit package installations and must not interrupt active Bots.

The Windows updater compares the packaged application version with the latest stable GitHub Release. The build command always passes `--publish never`; only the final workflow step may create or upload a Release, preventing electron-builder's tag-triggered implicit publishing from producing partial assets.

## macOS installation and maintenance

- For a verified unsigned build, on first launch, use Finder's Open command or System Settings > Privacy & Security to approve the application. Do not claim Apple notarization.
- When separately authorized, reach the physical Mac through its verified Tailscale address and SSH identity for managed internal upgrades and verification.
- Inspect every managed Bot's `active-runs.json` before replacing the application or restarting a Bridge process.
- Use a verified arm64 artifact from the separate build, or transfer reviewed source with explicit authorization.
- Build, install, and verify on the physical Apple Silicon Mac. Keep persistent data outside the application bundle.
- Confirm the inventoried managed Bots, Provider environments, Profiles, Codex Homes, MCP servers, and Skills after any affected update.
- The macOS in-app updater remains outside the supported distribution contract; installation and managed upgrades are explicit operations.

## Runtime safety

Count a manual Bot in the recovery roster if it was running before the update. An outstanding recovery marker is visible in desktop state, including malformed markers. Use the [receipt checker](../../../docs/native-regression-guide.md) to compare the originally recorded plan against the completed Windows verification output. A successful installer exit alone cannot certify a rollout. An empty roster needs separate first-install checks.

- Downloading an update does not stop a Bot.
- Installation is refused while any client-managed Bot has an active task.
- Immediately before installation, online client-managed Bots are stopped without changing their auto-start settings.
- Their names are persisted under `%LOCALAPPDATA%\CodexFeishuBridgeDesktop` and restored after the upgraded client launches.
- Script-managed and legacy Bots remain read-only and are never stopped by the desktop updater.
- Persistent Bot, Provider, workspace, Profile, and runtime data is outside the program directory and is preserved by NSIS upgrades.
- macOS persistent data is stored under `~/Library/Application Support/CodexFeishuBridgeDesktop`, outside the `.app` bundle, and is preserved during SSH-managed updates.
- On the current device, restart only affected script-managed Bots whose current `active-runs.json` contains no non-null run entries.
- Preserve unrelated local changes in every authorized checkout. Use a fast-forward only when Git can keep those changes intact.

## Signing

Windows requires a trusted Authenticode certificate to avoid SmartScreen warnings. macOS GitHub artifacts are published without a Developer ID signature or notarization and therefore show the standard first-launch warning.
