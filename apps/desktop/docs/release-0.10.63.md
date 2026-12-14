# Codex Feishu Bridge v0.10.63 更新说明（全仓深审收官版）

发布日期：2026-12-14

本版本基于全仓 167 个生产文件 + 28 个 PowerShell 脚本 + 85 个 IPC 信道 + 339 个 `async` 函数二轮无死角审计，一次性清零全部 5 项 P2 缺陷与 3 项 P3 体验瑕疵，补齐防御加固，并新增仓库永久性 L0–L4 分层检查与升级核对规范（零 CSS / 视觉布局改动）：

## 修复与加固明细

1. **Antigravity 批量分配渠道刷新 `configurationChangedAt`（P2-1）**（`apps/desktop/src/main/services/antigravity.cjs`）：
   - `assignAntigravityProvider()` 写入 `config.provider` 时同步更新 `configurationChangedAt = new Date().toISOString()`，防止下轮对话被旧的 `antigravity-defaults.json` 静默覆盖。
2. **Antigravity Bot 抽屉「刷新实时模型与强度」双根因修复（P2-2）**（`apps/desktop/src/renderer/components/bot-drawer.js`、`apps/desktop/src/main/services/antigravity.cjs`）：
   - 修正抽屉刷新入参字段为 `{ id: providerId }` 并在后端兼容 `raw.id || raw.providerId`，第三方 Gemini API 渠道不再误查 `official`；
   - 新增 `extractAntigravityDrawerCatalog()` 解析 ACP `res.configOptions`（拆分基础模型与 `thought_level` 档位）并兼容扁平模型后缀推导，始终保留「原生默认（`""`）」与 `max` 等真实档位，不再把当前配置静默降级为 `low`。
3. **修复 `probeClaudeLiveCapabilities` 漏写 `await`（P2-3）**（`apps/desktop/src/main/services/claude-providers.cjs`）：
   - 补齐 `await inspectClaudeRuntime({ userHome: options.userHome })`，消除未显式传 `claudePath` 时 `(Promise).runtimePath` 恒为 `undefined` 导致误报 Claude CLI 不可用的问题。
4. **修复新建 Claude Bot 静默忽略「交互审批 (`manual`)」权限模式（P2-4）**（`apps/desktop/src/main/services/claude-bots.cjs`）：
   - `createClaudeBot()` 与 `previewClaudeFactory()` 校验并保留用户选择的 `permissionMode`（`bypassPermissions` / `manual`），不再硬编码为 `bypassPermissions`。
5. **修复桌面端「接管现有 Bot」按钮读取错误返回结构（P2-5）**（`apps/desktop/src/renderer/views/bots.js`）：
   - 兼容 `desktop:preview-legacy-adoption` 返回的数组结构并展示 `ready` / `queueable` / `blockers` 详情，不再恒提示「未检测到遗留脚本 Bot」。
6. **三项桌面端交互体验修复（P3-1 / P3-2 / P3-3）**：
   - Bot 抽屉实时日志开启 3 秒自动刷新后保留 `#log-filter-input` 筛选关键词、输入焦点与过滤结果（`bot-drawer.js`）；
   - 删除全局 Provider 确认框正确展示 `referencedBots` / `blockers` 并在存在引用时禁用删除按钮，同步隔离空间先过滤存在真实增改的目标（`providers.js`）；
   - `discardFactoryQueue()` 返回真实 `discardedCount`（`workspace-factory.cjs`）。
7. **底层防御加固**：
   - `supervisor.cjs` 批量重启前补充 `antigravity` CLI 运行时预检（与 `codex` / `claude` 对称）；
   - Claude / Antigravity 流式刷卡 Promise 链补 `.catch(() => {})` 防断链；
   - 关键 JSON 配置文件读取统一剥离 UTF-8 BOM（`\uFEFF`）。
8. **新增永久性仓库分层体检与升级规范**：
   - 新增 [`docs/audit-and-upgrade-checklist.md`](../../../docs/audit-and-upgrade-checklist.md)（L0 红线底线 → L1 飞书日常对话核心 → L2 桌面管理与跨层契约 → L3 体验/兼容/文档 → L4 一键静态扫描、测试、打包、静默升级与 GitHub 同步流水线），并接入 `AGENTS.md` 与 `README.md`。

## 回归测试与构建验证

- 根仓库 `npm run check`：**509 / 509** 全部通过。
- 桌面端 `npm --prefix apps/desktop run check`：**346 / 346** 通过（3 项非 Windows 跳过，含新增 6 项 `apps/desktop/test/v01063-final-audit-fixes.test.cjs` 用例）。
- L4 全仓静态扫描：**167 / 167** 生产 JS/CJS/MJS 零语法错误、**28 / 28** `.ps1` AST 零错误、**339** 个 `async` 函数 `missingAwait = 0`、**85 / 85** IPC 三端 1:1 匹配。
- Windows 安装包构建：`npm --prefix apps/desktop run dist:win` + `checksums` + `verify:release` + `--smoke-test`（退出码 `0`）全绿，产出 `Codex-Feishu-Bridge-Setup-0.10.63.exe`（`141.4 MB` / `148,293,657` 字节）。
