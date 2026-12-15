# Codex Feishu Bridge v0.10.66 更新说明（全链路 8 层深度提速 Phase 1 + Phase 2）

发布日期：2026-12-15

本版本在保持全部功能、安全策略、IPC 契约与界面排版零回归的前提下，一次性落地全链路 8 层速度优化（Phase 1 + Phase 2），覆盖 Codex 切回原渠道免冷启、飞书附件零冗余 `mget`、高频卡片按钮直派、Antigravity 与 Claude 热路径去阻塞与增量缓存、数学公式渲染 5–10× 提速、20 Bot 启动去 20× PowerShell/WMI 风暴，以及桌面端全并行探针与并发升级恢复，并将对应防退化红线永久写入 GitHub 审计规范。

## 提速与加固明细

### 1. Codex 切回原渠道、OAuth 刷新与飞书消息入口
- **A → B → A 切回原渠道免冷启动**（`src/codex/thread-continuity.mjs`、`src/codex/runner.mjs`）：`prepareProviderBinding` 在恢复原始会话前通过本地磁盘 `loadCodexThreadResumeInfo`（~5ms）验证可续接性，开启 `canRestoreOriginalDeferred` 后直接恢复原 `sourceNativeId`，无需同步冷启动 `codex app-server`，将 `8.8s` 切回耗时压至 `< 2s`。
- **OAuth 刷新零 MCP 注入**（`src/codex/openai-accounts.cjs`）：`refreshWithCodex` 增加 `-c mcp_servers={}`，消除短命刷新拉起 7+ 个 MCP Server 浪费的 `5–8s`。
- **修复附件入口 100% 强制 `mget` 缺陷**（`src/attachments/intake.mjs`）：修复 `enqueueSeq >= 1` 被误传为 `wasQueued: true` 导致所有图片/文件消息无条件重查飞书 `mget` 的问题，省去每条附件消息 `150–400ms` 网络往返。
- **高频卡片按钮直派零锚点**（`src/feishu/card-actions.mjs`）：将 `confirm_delete`、`reset_confirm`、`new`、`compact` 纳入直派集合，省去一次额外锚点消息创建（`150–300ms`）；保留 `continue`、`retry` 原有锚点契约。
- **消除飞书直连热路径冗余 JSON 往返**（`src/feishu/lark-cli.mjs`）：`larkJsonWithData` 直接透传 payload 对象给 `directApi.request`，不再经过 `stringify → parse → stringify`。

### 2. Antigravity、Claude Code 与数学公式渲染器
- **Antigravity 增量扫描与侧栏 mtime 缓存**（`src/antigravity/native-sessions.mjs`）：`getAntigravityLastCompactedAt` 在 transcript 追加写入时改为从上次偏移前 `4KB` 增量尾扫；`isInAntigravityDesktopSidebar` 对 `.pb` Protobuf 增加 `(mtimeMs, size)` 缓存。
- **Antigravity ACP 跳过冗余 `set_config_option`**（`src/antigravity/acp-client.mjs`）：当目标 `model` 与 `thought_level` 已与当前会话一致时跳过重复 RPC（模型变更时仍严格下发 `thought_level`，保持原生一致性）。
- **Antigravity / Claude 开轮去阻塞**（`src/antigravity/bridge-runner.mjs`、`src/claude/bridge-runner.mjs`）：首轮启动前的会话落盘由同步 `await flush()` 改为防抖 `schedule()`；切会话淘汰旧热进程改为后台非阻塞 `void retireWarmSession(...)`。
- **Claude 路径与能力探测全面缓存并行**（`src/claude/bridge-runner.mjs`、`src/claude/native-sessions.mjs`、`src/claude/cli-client.mjs`、`src/claude/commands.mjs`）：缓存 `.jsonl` 路径并新增零读盘 `countClaudeNativeSessions` 与 `(mtimeMs, size)` 摘要缓存；`CAPABILITY_CACHE_TTL_MS` 扩至 `60m`（带凭据哈希隔离）；`probeClaudeCapabilities` 收到 `control_response` 立即返回并在后台关闭子进程（省 `400ms`）；`/model capability` 并行拉取模型目录与实时能力。
- **数学公式渲染器 5–10× 提速**（`src/feishu/cards/formula-renderer.mjs`）：裁剪 KaTeX CSS 中旧版 `.woff`/`.ttf` 字体回退仅保留 `.woff2`（内嵌体积缩减 ~70%）；采用单页壳（`formulaShellHtml`）一次载入样式 + `page.evaluate` 替换公式片段；上传改为 4 并发有界流水线并严格保持槽位顺序。实机 8 张复杂公式端到端渲染总计仅 ~`859ms`（约 `107ms`/张）。

### 3. 20 Bot 启停底盘与生命周期
- **消灭启动期 20× 同步 PowerShell/WMI 风暴**（`codex-feishu-bridge.mjs`）：移除单实例锁写入时的同步 `ownProcessStartTime()` PowerShell 调用（`matchesBridgeOwner` 仍严格校验 `pid` + `node.exe` + 完整 `entryPath` + `createdAt <= startedAt`，完全防 PID 复用）。
- **毫秒级 `bridge.stop` 响应与并行停机**（`src/runtime/lifecycle.mjs`）：新增 `fs.watch(stopDir)` 监听配合 `1000ms` 兜底轮询，并将 `shutdownCallbacks` 改为 `Promise.allSettled` 并行清理。
- **桌面端 Supervisor 合并与缓存**（`apps/desktop/src/main/services/supervisor.cjs`）：`readSeenEventsSummary` 增加 `(mtimeMs, size)` 缓存；新增 `40ms` 微批合并 WMI 查询 `inspectBridgeOwnersCoalescedAsync`；Windows 用户环境变量缓存 `20s`；`launchBot` 轮询由 `400ms` 降至 `150ms`；定向重启仅巡检目标 Bot。

### 4. 桌面端冷启、全并行探针与 UI 体验修复
- **协议代理非阻塞预热与并行启动**（`apps/desktop/src/main/services/protocol-proxy.cjs`）：存在缓存模型目录时后台刷新上游模型，不再卡住桌面冷启，多渠道代理并发启动。
- **应用升级停机/恢复与批量重载并发化**（`apps/desktop/src/main/index.cjs`、`update-recovery.cjs`、`claude-reconfiguration.cjs`、`codex-reconfiguration.cjs`）：`prepareUpdateInstall` 与 `restoreUpdateBots` 按并发度 `6` 并行处理并保持确定性顺序；Claude/Codex 配置队列按并发度 `4` 并行处理空闲 Bot 并复用单次状态快照；冷缓存 TTL 延至 `10m`。
- **MCP 健康矩阵与模型源登录全并行**（`apps/desktop/src/main/services/mcp-health.cjs`、`model-source.cjs`、`antigravity.cjs`）：MCP 探针由串行循环改为 `Promise.all` 并发（受 `boundedExec(3)` 约束）；`listDesktopModelSources` 复用外部传入的 `managedBots` 并并行执行 `inspectLogin`；`saveAntigravityProvider` 合并为单次 ACP 会话完成验证与模型拉取。
- **UI 防折回与防抖**（`apps/desktop/src/renderer/main.js`、`views/bots.js`）：修复 10 秒轮询中误用 `.view-section.active details[open]` 导致展开详情面板反复收起的问题（改为 `.view.active details[open]`）；Bot 搜索框增加 `150ms` 防抖。

### 5. 永久性 L0–L5 检查规范与自动化红线同步升级
- 在 [`docs/audit-and-upgrade-checklist.md`](../../../docs/audit-and-upgrade-checklist.md) 的 `L1.5` 补充公式渲染、20 Bot 批量启动、A→B→A 切回与桌面冷启速度基线与防退化条款；
- 在 `L4 第 1 步` 自动化脚本 `speedGuardIssues` 新增 6 项红线拦截，防止未来回退为同步 WMI 启锁、附件 `wasQueued: enqueueSeq > 0`、`refreshWithCodex` 漏关 MCP、公式 CSS 退回 `.woff/.ttf`、桌面 `<details>` 选择器回归或 MCP 探针退回串行。

## 回归测试与构建验证

- 新增根仓库回归测试 [`test/v01066-full-stack-speed-optimizations.test.mjs`](../../../test/v01066-full-stack-speed-optimizations.test.mjs)（`10 / 10` 通过）与桌面端回归测试 [`apps/desktop/test/v01066-desktop-speed.test.cjs`](../test/v01066-desktop-speed.test.cjs)（`6 / 6` 通过）。
- 根仓库 `npm run check`：**529 / 529** 全部通过（0 失败）；`npm run smoke:app-server-pool` 通过（`coldInitializeMs=365`, `warmInitializeMs=0`）；`npm run smoke:formulas` 通过（8 张公式 `8/8` 成功，总计 ~`859ms`）。
- 桌面端 `npm --prefix apps/desktop run check`：**352 / 355** 通过（0 失败，3 项非 Windows 跳过）。
- L4 全仓静态门禁：`28/28` `.ps1`、`219/219` JS、`600` `async` 函数（`missingAwait = 0`）、`85/85/85` Invoke IPC + `4/4/4` Push IPC、`secretLeaks = []`、`suspiciousUntracked = []`、`speedGuardIssues = []`、`poolGuardIssues = []`。
- Windows 安装包构建：`npm --prefix apps/desktop run dist:win` + `checksums` + `verify:release` + `--smoke-test`（退出码 `0`）全绿，产出 `Codex-Feishu-Bridge-Setup-0.10.66.exe`（`141.4 MB` / `148,298,973` 字节，本地构建 SHA-256 `427545e50a24689ae1f05b665e18ea8a7afc89f24c799e1821ca3fcb7fa3aee9`）。
