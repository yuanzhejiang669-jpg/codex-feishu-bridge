# Codex Feishu Bridge v0.10.65 更新说明（悬浮卡片与渠道/模型/强度切换全链路提速）

发布日期：2026-12-15

本版本根治飞书悬浮卡片点击「确认切换渠道」「思考强度」「确认切换模型」耗时过长（此前经常卡 12–15 秒）的全链路性能瓶颈，通过零 MCP 探针、24 小时已验证与目录直认跳过冗余测活、统一 5 分钟模型目录缓存、切后异步预热热池与 Claude 并行拉取，将常规切换压至 `0.3–1.5 秒`，并把该类慢操作防退化红线固化进 GitHub 永久性 L0–L5 审计规范。

## 提速与加固明细

1. **Codex 短命探针零 MCP 化 + 进程级缓存 `codex --version`**（`src/codex/runner.mjs`）：
   - `startAppServerClient` 支持 `disableMcp: true`（同时尊重全局 `CONFIG.disableMcp`），自动注入 `-c mcp_servers={}` 并跳过 `cloakbrowser` 启动参数；
   - `withConfigClient` 与 `testCurrentProviderModel` 全部传 `disableMcp: true`，彻底消除短命测活白白加载 7+ 个 MCP Server 浪费的 `5–8 秒`；
   - 新增进程级缓存 `resolveCodexCliVersion()`，官方账号查询目录时不再每次重复拉起 `codex --version` 子进程。
2. **智能跳过冗余 LLM 测活 + 慢路径即时进度反馈（方案 A）**（`src/codex/runner.mjs`、`src/providers/session-switch.mjs`、`src/commands/router.mjs`）：
   - `prepareProviderBinding` 放宽 60 秒硬门槛：当目标渠道未发生过本目标故障，且模型在 `verifiedModels` 24 小时凭据作用域缓存内 **或** 刚由目标渠道在线模型目录确认存在时，直接跳过耗时的 `"Reply only OK."` LLM 测活；
   - 仅区分本目标重试（`previousFailureOnTarget`）与逃离旧故障渠道，避免从坏渠道切走时误惩罚健康目标渠道；
   - 仅在真正进入目录外冷测活或本目标故障重验时，先即时下发 `⏳ 正在验证目标渠道与模型可用性…` 进度提示，再执行零 MCP 轻量测活。
3. **统一 5 分钟 `modelListCache` 覆盖所有配置命令与强度校验**（`src/commands/router.mjs`、`src/codex/runner.mjs`）：
   - 抽出统一缓存读取器 `getCachedProviderModels()`，接入 `/provider`、`/model`、`/model list`、`/model capability`、`/effort` 与 `validateReasoningSelectionLive`；
   - `assertCurrentProviderModelAvailable` 接收复用目录 `{ listed }`，点击悬浮卡片强度按钮或模型提交时彻底消灭重复实时 `/models` 网络请求；
   - 同步输出结构化 `command completed` 遥测日志（`durationMs` / `cacheHit` / `probed`）。
4. **切换渠道后后台异步预热 `appServerPool` 热池**（`src/codex/runner.mjs`、`src/commands/router.mjs`）：
   - 发出切换确认卡片后非阻塞触发 `prewarmAppServerPool(session)`（空闲且无冲突任务时单飞初始化新渠道热进程），将切完渠道后下一句发消息的 `3–8 秒` 冷启动提前在用户阅读/打字间隙消化。
5. **Claude `/provider` 并行拉取模型目录与实时能力**（`src/claude/commands.mjs`、`src/claude/bridge-runner.mjs`）：
   - 将原先串行 `await fetchModels` + `await fetchLiveCapabilities` 改为 `Promise.allSettled` 并行执行，并补充 `command completed` 耗时遥测。
6. **永久性 L0–L5 检查规范与自动化门禁同步升级**（`docs/audit-and-upgrade-checklist.md`）：
   - 在 `L1.5` 增补悬浮卡片配置切换耗时基线（`< 1.5s` / 告警线 `> 4s`）及第 6 条热路径防变慢红线；
   - 在 `L4 第 1 步` `speedGuardIssues` 新增自动化检查：拦截 `withConfigClient`/`testCurrentProviderModel` 漏传 `disableMcp: true`、`validateReasoningSelectionLive` 绕过缓存或 Claude `/provider` 退回串行；
   - 在 `L4 第 1.5 步` 遥测脚本新增 `recentCommand24h`（P50 / min / max）与 `L5.1` 真机悬浮卡片提速验收项。

## 回归测试与构建验证

- 新增回归测试 [`test/v01065-floating-card-and-provider-speed.test.mjs`](../../../test/v01065-floating-card-and-provider-speed.test.mjs)（6 项用例，覆盖零 MCP 探针契约、`codex --version` 进程缓存、`prepareProviderBinding` 方案 A 四种场景、路由统一缓存与遥测、`prewarmAppServerPool` 单飞预热与忙碌避让，以及 Claude `/provider` 并发实测）。
- 根仓库 `npm run check`：**519 / 519** 全部通过；`npm run smoke:app-server-pool` 实机热池冒烟通过（`coldInitializeMs=369`, `warmInitializeMs=0`）。
- 桌面端 `npm --prefix apps/desktop run check`：**346 / 346** 通过（3 项非 Windows 跳过）。
- L4 全仓静态门禁：`28/28` `.ps1`、`219/219` JS、`599` `async` 函数（`missingAwait = 0`）、`85/85/85` Invoke IPC + `4/4/4` Push IPC、`secretLeaks = []`、`suspiciousUntracked = []`、`speedGuardIssues = []`、`poolGuardIssues = []`。
- Windows 安装包构建：`npm --prefix apps/desktop run dist:win` + `checksums` + `verify:release` + `--smoke-test`（退出码 `0`）全绿，产出 `Codex-Feishu-Bridge-Setup-0.10.65.exe`（`141.4 MB` / `148,295,706` 字节，本地构建 SHA-256 `7bfaab7d1301cdcf87ff76c7f67bf31a257954b335ad7e7617cda35a3e4012db`）。
