# Codex Feishu Bridge 分层全量检查与升级核对规范（L0–L5 终极版）

> **定位**：本项目在 GitHub 上的永久性、系统级质量体检与版本发版总纲（面向人类维护者与所有 AI Agent：Antigravity / Codex / Claude Code）。  
> **使用时机**：每当需要对客户端执行「全局 Bug 排查」「速度/内存体检」「外部 CLI 升级兼容评估」「新特性升级」或「发版前验收」时，**必须按 `L0 → L1 → L2 → L3 → L4 → L5` 逐层核对，禁止跳层、禁止口头拍胸脯**。  
> **执行红线**：
> - 做只读体检（`/plan` 或审计阶段）时，**严禁修改任何仓库源码**，所有结论必须附精确 `文件:行号` 或命令实证。
> - 非明确 UI 需求时，**零 CSS / 视觉布局改动**，优先采用最小定点修改。

---

## 统一四态验收口径（强制执行）

任何审计或发版验收，**每一条检查项**都必须记录「检查方法 / 通过标准 / 实际结果 / 验证证据 / 未验证原因」，且结论仅允许以下四种状态：

| 状态 | 含义 | 硬性约束 |
| --- | --- | --- |
| **通过** | 已实际执行检查或实测，且满足通过标准 | 必须附精确 `file:line`、命令输出或截图实证 |
| **失败** | 发现明确不符合标准或报错 | 必须定级（P0–P3）并给出复现路径 |
| **未验证** | 本次未实际运行（如无真机/无 Linux 环境/未做断电演练） | **严禁计为“通过”**，必须写明未验证原因 |
| **不适用** | 该次改动完全不涉及此平台或模块 | 必须写明不适用依据 |

> **禁令**：严禁仅凭静态扫描或单元测试通过，就宣称端到端真实收发、卡片按钮、原生看图或故障恢复“完全正常”。

---

## 快捷触发指令（发给 AI Agent 时可直接复用）

### 模板 A：系统级全量体检与发版前验收（L0–L5）

```text
请严格按照仓库中的 docs/audit-and-upgrade-checklist.md 从 L0 到 L5 逐层检查当前客户端：
1. 先跑完 L4 第 1 步全仓静态体检（219+ JS/MJS/CJS + PS1 AST + 增强版漏 await + 三端 IPC 与 Push 通道 + 密钥防提交 + 速度红线）和第 1.5 步本机整棵进程树内存/直连/附件/24h 测速体检；
2. 逐层核查 L0 安全权限与磁盘、L1 飞书链路/31 命令/原生视觉/速度、L2 跨层契约/外部 CLI 兼容/更新回滚、L3 交互与跨平台、L5 真机端到端验收；
3. 按「通过 / 失败 / 未验证 / 不适用」四态标准及 P0–P3 分级输出带精确 file:line 实证的报告，严禁把未验证计为通过；
4. 若需要升级发版，须先出最小修复方案，获批后再执行编码、单测、Smoke 套件、GitHub Release 发布与校验和核验、安全静默升级与真机终验。
```

### 模板 B：专项测速、整棵进程树内存与慢响应只读归因

```text
请严格按照 docs/audit-and-upgrade-checklist.md 的 L1.5 与 L4 第 1.5 步做一次只读测速、内存与慢响应归因：
1. 运行 L4 第 1.5 步脚本，采集当前版本、整棵进程树内存（桌面端 + Bridge + 全部 lark-cli/conhost + 活跃引擎）、每 Bot lark-cli 数量、直连密钥覆盖率、工作区附件占用、近 24h cardOpenMs 分布与上游断流重试；
2. 对照最近一次慢回复的 codex-feishu-bridge.log 与对应引擎日志（如 antigravity-acp.log.* / rollout-*.jsonl），按「Bridge 自身 / 正常冷启动 / 上游代理断流 / 高思考与长会话或上游目录降级」精确拆解耗时；
3. 用通俗大白话说明根因与最快提速建议，不误改客户端代码。
```

---

## 严重级别与发版门禁

| 级别 | 判定标准 | 发版门禁 |
| --- | --- | --- |
| **P0** | 进程崩溃/死锁、密钥明文泄露或误提交、跨 Bot/群聊越权、工具权限策略失效、持续高强度写盘、所有 Bot 无法收发、升级失败无回滚路径 | **必须立即阻断修复** |
| **P1** | 核心链路故障（三引擎对话中断、飞书直连失败不回退、卡片按钮无响应、原生识图失效或被 OCR 冒充、斜杠命令/`/cron` 失效、上游目录导致思考强度静默降级、重启丢会话） | **必须修复后再发版** |
| **P2** | 确定性功能缺陷（配置保存被旧默认值覆盖、权限模式被忽略、漏 `await`/IPC 键名或返回类型错配、遗留接管按钮失效） | **纳入当期或收官版清零** |
| **P3** | 轻度 UI/UX 瑕疵（自动刷新清筛选框、弹窗计数/阻断文案不准确、冗余确认弹窗） | **顺手清零，不留债** |

---

## L0 — 安全、权限策略、密钥与磁盘治理层（一票否决）

每一次检查与升级都必须**最先核对 L0**：

### L0.1 凭据安全、零明文与 Git 密钥防提交
- [ ] **禁止明文落盘**：API Key、OAuth Token、飞书 `App Secret` 仅通过系统安全存储（Windows DPAPI / macOS Keychain / Linux Secret Service，Linux 拒绝 `basic_text` 回退：`secure-storage.cjs:14`）加密保存，绝不写入 `bot.json`、`config.toml`、`workspace-factory.json` 或 Git 仓库。
- [ ] **子进程环境变量隔离**：`codex-feishu-bridge.mjs` 读取 `FEISHU_APP_SECRET` 存入内存闭包后必须立即 `delete process.env.FEISHU_APP_SECRET`，防止泄露给 Codex / Claude / Antigravity 子进程及终端命令。
- [ ] **日志与报错脱敏**：检查 `src/logging/`、`bot-logs.cjs`、`provider-setup.cjs`、`claude-providers.cjs`，确保 HTTP 错误体与日志输出已脱敏密钥与 Bearer Token。
- [ ] **本机代理鉴权**：`protocol-proxy.cjs` 仅监听 `127.0.0.1`，校验 `Origin` 拒绝跨站请求（`protocol-proxy.cjs:131-138`）并使用 `crypto.timingSafeEqual` 比对 Bearer 密钥。
- [ ] **`.gitignore` 与提交前密钥门禁**：确认 `.gitignore` 覆盖 `.env*`、`**/bridge-token.js`、`**/bridge-token.local.js`、`**/*key-pool*.json`、`**/*router-state*.json`、`auth.json`、`config.toml`；每次发版前必须通过 `L4 第 1 步` 的未忽略敏感文件与明文密钥自动扫描，绝不裸跑 `git add .` 把本机令牌带进 GitHub。

### L0.2 权限边界、群聊触发、工具策略与 Prompt Injection 防护
- [ ] **谁能让 Agent 干活（私聊 / 群聊全覆盖）**：
  - 不仅校验卡片按钮、`/delete` 和跨 Bot 共享会话，还必须核查**群聊中非主用户的普通文本/@消息**在 `OwnerGuard`（`src/runtime/owner-guard.mjs`）下的拦截策略，确认 `openId` 与 `unionId`（`on_*`）双重校验无绕过。
- [ ] **工具自动执行策略与可信目录**：
  - 核查 `apps/desktop/src/main/services/permission-policy.cjs`、`permission-policy.json`、`recommended-permission-policy.json` 及 `trusted-codex-homes.cjs`，确认 Agent 自动执行边界、信任目录授权和飞书权限清单一致；
  - 新建/编辑 Claude Bot（`claude-bots.cjs` / `bot-config-editor.cjs`）和 Antigravity Bot（`antigravity.cjs`）时，用户勾选的 `manual` / `default` / `plan` 等审批模式必须真实落盘并透传到 `supervisor.cjs`，严禁硬编码成完全授权（`v0.10.63 P2-4` 教训）。
- [ ] **附件 / 文档 / 外部网页 Prompt Injection 防护**：核查从飞书群聊、文档评论、附件文件传入模型的上下文包装逻辑（`src/feishu/doc-comments.mjs`、`src/attachments/intake.mjs`），确保不可信外部内容不会绕过主人鉴权或触发非预期的敏感删除/支付动作（如 `codex_android_control` 的 `strict` 支付硬拦截）。
- [ ] **跨 Bot / 跨账号 / 跨渠道隔离矩阵**：验证不同 Bot 的 `codexHome` / `claudeHome` / `antigravity` 凭据目录、`cloakbrowser` 浏览器 Profile、加密密钥（`lark-secret.bin`）和 `sessions.json` 互相隔离不串台；`/delete` 必须经两步快照确认（`/delete` → `/confirm delete`）并防符号链接越界；`safe-cache-cleaner.cjs` 严格限定白名单子目录。

### L0.3 原子落盘、并发锁与单实例防护
- [ ] **原子写与回滚**：所有 `bot.json`、`config.toml`、`claude-providers.json`、`sessions.json`、`features.json`、`cron-jobs.json` 写入必须走「临时文件 → 校验 → 原子 `renameSync` → 失败回滚」。
- [ ] **UTF-8 BOM 容错**：所有配置文件 `JSON.parse` / `TOML.parse` 入口均需 `.replace(/^\uFEFF/, "")`。
- [ ] **跨进程锁与单实例验活**：Windows `bridge-process-identity.cjs` 必须校验 PID + 进程名 + 入口脚本 + 进程创建时间（防 PID 复用误杀）；共享会话租约（`shared-sessions.mjs` / `native-lock.cjs` / `account-lock.cjs`）超时和异常释放完整。

### L0.4 磁盘写放大、长期保留治理与整棵子进程树清理
- [ ] **写放大控制**：确认 Bridge 与桌面端无「每条增量重写整个大日志」的写放大；`active-runs.json`、`seen-events.json` 保持紧凑有界。
- [ ] **长期磁盘增长监控（附件与缓存）**：监控各 Bot 工作区 `.codex-feishu-attachments/` 的累计占用（通过 `L4 第 1.5 步` 自动统计；单机超过 `2 GB` 时提醒通过归档或安全清理释放），确认日志轮转、临时公式 PNG（`finally` 必删）与缓存目录不会无上限吃满系统盘。
- [ ] **整棵子进程树干净清理**：`lifecycle.mjs`、`process-runner.mjs`、`supervisor.cjs` 退出/重启时递归回收整个进程树（Windows `taskkill /T /F`），绝不残留僵尸 `node.exe`、`lark-cli.exe`、`conhost.exe`、`codex.exe`、`claude.exe`、`agy.exe`。

---

## L1 — 飞书日常对话、全量命令、原生视觉与速度层（三引擎统一）

### L1.1 飞书接入、直连加速与降级
- [ ] **直连 HTTPS API（`src/feishu/direct-api.mjs` + `src/feishu/lark-cli.mjs`）**：
  - `tenant_access_token` 单飞缓存与过期前自动续期；
  - `401`/失效码单次刷新，`429` 退避重试，瞬时网络抖动仅对幂等请求重试；
  - 无直连密钥或非 Bot 身份自动平滑回退 `lark-cli.exe`，绝不阻断回复；
  - 二进制/JSON/无后缀资源下载按真实内容处理，不误把 `.json` 附件当成飞书错误 JSON（`v0.10.60` 教训）。
- [ ] **事件分发与抗重放**：`event-dispatcher.mjs`、`seen-events.mjs`、`event-replay-guard.mjs`、`recalled-messages.mjs` 正确处理重启宽限窗口、重复事件去重与撤回消息忽略。
- [ ] **可选监听子进程自愈**：`card.action.trigger`、文档评论、机器人菜单等附加消费进程意外退出后具备指数退避自愈（2s–60s），且不产生重复关闭回调。

### L1.2 实时卡片、公式渲染与按钮交互
- [ ] **首包直发与节流刷卡（`src/feishu/cards/managed-card.mjs` / `run-card.mjs`）**：首包 Leading-Edge 立即发出（`card.lastFlushAt = 0`，无 400ms 空等）；流式刷卡 Promise 链使用 `.catch(() => {}).then(...)` 防单次失败毒化后续更新；终态严守飞书 Card 2.0 28 KB 字节预算与 UTF-16 安全截断（不劈裂 Emoji 代理项）。
- [ ] **终态卡片降噪**：普通回复完成后的卡片底部仅保留单条蓝色折叠条（`**N 个步骤已完成**`，最多保留最近 20 条明细），不自动展开红色报错卡片。
- [ ] **Markdown 与公式排版（`primitives.mjs` / `formula-renderer.mjs`）**：缩进引用、窄表格、围栏代码块、`file:///` 路径与 KaTeX/Playwright 公式异步升级正常；公式临时 PNG 必在 `finally` 清理且浏览器有空闲关闭定时器。
- [ ] **悬浮卡片按钮与交互表单（`action-cards.mjs` / `card-actions.mjs` / `synthetic-events.mjs`）**：合成事件 `event_id` 必带唯一前缀（`synthetic_*`）不与原始事件撞车；Card 2.0 `form` 提交按钮仅用 `form_action_type: "submit"` 不写冲突 `behaviors`；手机端思考强度按钮对称分排防截断；⚡ 面板「停止」按聊天维度生效，运行卡片「停止」精准停对应 run；`compact` 按钮启用短防抖（`shortDebounce: true`），防单次失败后 10 分钟内无法在同张卡片重试（`v0.10.64` 教训）。

### L1.3 附件、图片与原生视觉防伪专项
- [ ] **无后缀文件魔数识别（`src/feishu/attachments.mjs`）**：飞书直连下载的无后缀图片/音视频/PDF 自动读取文件头魔数补齐扩展名与真实 `mimeType`；文件消息里的无后缀图片自动晋升为视觉图片；多附件下载使用 `Promise.allSettled` 保留兄弟附件。
- [ ] **原生视觉专项 5 条硬核对（`src/attachments/vision-guard.mjs`）**：
  1. 当前模型/渠道是否正确声明图片输入能力；
  2. 切换渠道（如官方 ↔ 第三方中转）后图片能否继续原生直传；
  3. 模型侧是否真正收到图片 payload（Codex `localImage` / Claude base64 `image` / Antigravity ACP `image`）；
  4. 原生视觉失败或渠道不支持时是否明确提示降级，不静默丢图；
  5. **防伪造识图**：严禁在底层偷偷调用 OCR 提取文字后对外宣称“原生识图成功”；验收时必须使用**不含任何文字、需要辨认颜色与空间位置的测试图**验证真视觉（见 `L5.1`）。
- [ ] **纯附件暂存与 `/steer` 竞态**：纯图片/文件静默暂存，后续普通消息或 `/steer` 原子认领；`/clearqueue` / `/clearqueueall` 推进代次（`steer-generation.mjs`）并清理未消费附件。

### L1.4 三引擎执行器、全量 31 个斜杠命令、`/cron` 与防静默降级
- [ ] **30 分钟热会话保活、单写者互斥与热池强制复用（`v0.10.64` 教训）**：Codex / Claude / Antigravity 统一保持 `30 * 60_000`（30 分钟）空闲热保活（`codex-feishu-bridge.mjs:165-168`），单 Bot 最多 1 个热会话；Antigravity 后台观察退出平滑降级入热池（`demoteBackgroundToWarm`）；切模型/渠道/权限模式或 `/new`/`/reset` 立即退休旧热进程，且 `app-server-pool.mjs` 在退休旧空闲进程时必须 `await stop()` 退出后再拉起新进程。**Codex 单写者红线**：新版 Codex CLI 对单 thread 强制独占写锁（`already has an active writer`），因此 `src/codex/runner.mjs` 中所有操作已有 thread 的路径（`runCodexAppServer`、`compactAppServerThread`、`withAppServerThread`、`runGoalLoop`、`prepareProviderBinding`）必须统一经 `appServerPool` 复用同一热进程，严禁绕过热池另起第二个 `codex app-server`（由 `L4 第 1 步` 自动扫描强制拦截）。
- [ ] **全量 31 个斜杠命令与别名全覆盖（对照 `src/commands/parser.mjs`）**：
  - 会话管理（11）：`/new`、`/reset`、`/list`、`/sessions`、`/switch`、`/rename`、`/delete`、`/del`、`/rm`、`/confirm`（`/confirm delete`）、`/compact`
  - 状态与控制（10）：`/help`、`/how`、`/status`、`/now`、`/context`、`/stop`、`/stopall`、`/queue`、`/clearqueue`、`/clearqueueall`
  - 模型、渠道与模式（7）：`/model`（`list|refresh|save|clear|effort`）、`/effort`、`/provider`（`list|save|clear`）、`/fast`、`/mode`（Antigravity）、`/goal`（Codex）、`/steer`
  - 审批与定时（3）：`/approve`、`/deny`、`/cron`
  - 并验证原生 Skill 透传与各引擎能力差异的准确提示。
- [ ] **`/cron` 定时任务专项（`src/runtime/cron-jobs.mjs` + `src/commands/cron-command.mjs`）**：
  - 核查 `CRON_LIMITS` 边界：单 Bot 上限 `20` 任务、最小间隔 `10` 分钟、最大间隔 `7` 天、`2000` 字提示词上限、单 tick（`20s`）最多触发 `3` 个；
  - 核查**重启后防重复触发**与**离线错过补跑窗口**（`catchUpMs = 6 小时`：`cron-jobs.mjs:8`），确保短时重启能准确补跑一次、超过 6 小时或已触发过的任务绝不连环补发。
- [ ] **长任务空闲超时（无总时长硬顶）**：三引擎响应 `CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS`（默认 60 分钟，0 关闭），仅连续无进展才中止；Claude 超过 3 分钟无新流式事件仅温和提示不强杀。
- [ ] **跨渠道平滑切换与上游残缺目录防静默降级**：
  - 跨渠道正确执行上下文承接或无损回切；切模型未指定强度时通过 `pickCompatibleEffort` 适配最高兼容档；
  - **历史教训（`codexes.uk` 2026-12-14 事故）**：第三方代理的远程 `/v1/models` 可能对新模型（如 `gpt-6.3-astra`）误返回 `supported_reasoning_levels: ["none"]`，导致 Codex CLI 静默将用户选中的 `max`/`ultra` 截断为无思考 `none`。排查与发版时必须核查 `config.toml` 的 `model_catalog_url` / `api_key_model_discovery` 及实际 rollout `turn_context.effort`，严防静默降智。

### L1.5 端到端速度、整棵进程树内存基线与慢响应归因

#### 1) 关键链路与整棵进程树量化基线

| 阶段 / 指标 | 满血直连正常基线 | 回退 / 异常告警线 | 代码与遥测锚点 |
| --- | --- | --- | --- |
| 飞书卡片打开（`cardOpenMs`，与模型并行） | `400–1400 ms`（2 次直连 HTTPS） | `P50 > 2500 ms` 或 `parallelWithCodex: false` | `codex-feishu-bridge.mjs` / `managed-card.mjs` |
| 飞书单次更卡 / 按钮回包 / 小附件下载 | `< 300 ms`（直连 HTTPS） | `> 1500 ms`（疑似退回 `lark-cli.exe`） | `direct-api.mjs` / `lark-cli.mjs` |
| 本地斜杠命令（`/status` `/model` `/provider` `/list`） | `< 500 ms`（不进 LLM） | `> 2000 ms` | `src/commands/router.mjs` |
| 悬浮卡片配置切换（`/provider` `/model` `/effort`） | 缓存命中 `< 0.5 s`；首查目录 `< 1.5 s`；原路回切 `< 2 s`；目录外冷测活 `< 5 s`（带即时进度提示） | 常规/原路回切 `> 4 s`（疑似绕过 `modelListCache`、冷拉 `codex.exe` 或未带 `disableMcp: true`） | `src/codex/runner.mjs` / `src/commands/router.mjs` / `L4 第 1.5 步` `recentCommand24h` |
| 飞书附件预检与公式卡片异步升级 | 纯附件零多余 `mget`（`< 50 ms`）；10 条公式升级 `~1.5–2.5 s` | 附件误触发 `mget` 或公式重解析 `.ttf/.woff` 致超时退回原文 | `src/attachments/intake.mjs` / `src/feishu/cards/formula-renderer.mjs` |
| 桌面端 20 Bot 批量冷启与滚动重启 | 20 Bot 冷启 `~3–6 s`；滚动重启/恢复 `~6–12 s`；MCP 健康体检 `< 1.5 s` | 20 Bot 冷启 `> 15 s`（疑似每 Bot 同步 PowerShell WMI 或 `reg.exe` 回归） | `codex-feishu-bridge.mjs` / `supervisor.cjs` / `protocol-proxy.cjs` / `mcp-health.cjs` |
| 热会话命中投递（Bridge 收消息 → 进引擎） | `< 300 ms` | `> 2000 ms` | `app-server-pool.mjs` / `claude` & `antigravity` runner |
| 冷启动首次唤醒（空闲超 30 分钟后） | `3–8 s`（含鉴权 + MCP 预载） | `> 15 s` | `antigravity-acp.log.*` / `codex-feishu-bridge.log` |
| 首包刷卡等待（Leading-Edge） | `0 ms`（首包直发，后续节流 `400 ms`） | 首包出现 `400 ms+` 空等 | `managed-card.mjs`（`card.lastFlushAt = 0`） |
| 单在线 Bot 常驻 `lark-cli.exe` 数量 | **`≤ 3` 个 / Bot**（消息 + 卡片 + bus daemon） | `> 3` 个 / Bot（存在泄漏或孤儿守护进程） | `L4 第 1.5 步` 进程树统计 |
| 整棵常驻进程树总内存（桌面端 + 全部在线 Bridge + 全部 `lark-cli` + `conhost`） | **`< 1.4 GB`**（20 Bot 实测基线约 `1.0–1.2 GB`） | 空闲常驻持续 `> 2.2 GB`（内存或子进程泄漏） | `L4 第 1.5 步` 整棵进程树统计 |
| 活跃引擎子进程内存（`codex.exe` / `claude.exe` / `agy.exe`） | 按活跃会话单列统计（空闲 30 分钟后回落至 `0`） | 超过 30 分钟无对话仍长期驻留不回收 | `L4 第 1.5 步` 引擎子进程分项 |

#### 2) 热路径防变慢 7 条红线
- [ ] `direct-api.mjs`、`managed-card.mjs`、`card-actions.mjs`、`event-dispatcher.mjs` 绝不引入 `execFileSync` / `execSync` / `spawnSync`；
- [ ] 建卡保持 `parallelWithCodex: true`（绝不串行阻塞模型首字）；
- [ ] `ManagedCard` 保持 `card.lastFlushAt = 0`（Leading-Edge 零空等）且公式渲染纯异步；
- [ ] 三引擎热保活保持 `30 * 60_000` 且单 Bot 上限 `1` 热会话不回退；
- [ ] `union_id` 缓存（`24h / 60s / 10min`，`lark-cli.mjs:343-389`）、`tenant_access_token` 单飞缓存与模型目录缓存均保持有效；
- [ ] **配置切换与悬浮卡片防慢红线（`v0.10.65` 教训）**：Codex 短命探针（`testCurrentProviderModel`、`withConfigClient`）与 OAuth 令牌刷新（`openai-accounts.cjs`）必须禁 MCP（`disableMcp: true` / `mcp_servers={}`）；`/provider`、`/model`、`/effort` 与 `validateReasoningSelectionLive` 统一经 `getCachedProviderModels` 走 5 分钟缓存；`prepareProviderBinding` 对 24h 已验证、当次目录确认或原路回切（本地 rollout 有效）严禁冷启 `codex.exe`，切后异步 `prewarmAppServerPool`；Claude `/provider` 与 `/model capability` 并行拉取（`Promise.allSettled`）；
- [ ] **全栈热路径与桌面端防慢红线（`v0.10.66` 教训）**：`intake.mjs` 严禁将 `enqueueSeq > 0` 当作 `wasQueued: true` 迫使 100% 附件多跑 `mget`；`formula-renderer.mjs` 仅内联 `.woff2` 字体且单页复用 + 并发上传；`codex-feishu-bridge.mjs` 启动禁止每 Bot 同步调用 `ownProcessStartTime()`（PowerShell WMI 风暴）；`lifecycle.mjs` 并行执行 `shutdownCallbacks` 且 `fs.watch` 感知 `bridge.stop`；`mcp-health.cjs` 并发探针；`renderer/main.js` 保持 `.view.active details[open]` 选择器防 10 秒自动折叠。

#### 3) 慢响应四段归因法（不误改客户端）
1. **客户端 Bridge 慢**：`cardOpenMs P50 > 2500ms`、在线 Bot 缺失 `lark-secret.bin` 退回 `lark-cli`、或热会话投递 `> 2s` → 查客户端；
2. **正常冷启动**：空闲超 `30 分钟` 触发重拉进程（正常 `3–8s`）→ 属预期行为，仅 `> 15s` 时查 MCP 启动；
3. **梯子 / 上游网络断流重试**：日志出现精确 `60s` `unexpected EOF`、`wsasend ... forcibly closed`、`ETIMEDOUT` 或 `429` → 换稳定代理节点，切勿误改客户端；
4. **高思考档位 / 超长会话 / 上游目录降级**：`XHigh`/`ultra`/`max` 深度思考或几十轮大图超长上下文 → 日常降档或 `/new`；若发现异常快且无思考，核查 `rollout` 的 `turn_context.effort` 是否被上游目录降级为 `none`。

---

## L2 — 桌面客户端、跨层契约、外部 CLI 兼容与更新治理层

### L2.1 IPC 三端对齐与入参/返回契约
- [ ] **Invoke IPC 三端 1:1 校验**：`main/index.cjs`（`ipcMain.handle`）↔ `preload/index.cjs`（`ipcRenderer.invoke` + 暴露方法名）↔ `renderer/ipc.js`（`invoke(...)`）全 85 通道零缺失、零孤儿（由 `L4 第 1 步` 自动核对）。
- [ ] **Push IPC 三端 1:1 校验**：主进程 `webContents.send("desktop:...")` ↔ `preload` `ipcRenderer.on(...)` ↔ `renderer/ipc.js` `subscribeEvents` 全 4 条推送通道（`desktop:registration-progress`、`desktop:factory-registration-progress`、`desktop:bot-restart-progress`、`desktop:update-state`）零断链（由 `L4 第 1 步` 自动核对）。
- [ ] **入参键名与返回形状核对**：改动任何 IPC 时，必须成对核查调用点与主进程处理器的字段名和返回值结构（防 `v0.10.63 P2-2/P2-5/P3-2/P3-3` 错配重演）。

### L2.2 全仓异步漏 `await` 排查
- [ ] 运行 `L4 第 1 步` 增强扫描，覆盖 `async function`、`async` 箭头函数、`async` 方法三类声明，以及「直接 `.prop`」「`if (fn())`」「**先赋变量 `const r = fn(); r.prop`**」三种误用模式。

### L2.3 多配置源优先级与时间戳同步
- [ ] 凡修改 Bot 渠道/模型/思考强度的写盘路径（`bot-config-editor.cjs`、`claude-bots.cjs`、`antigravity.cjs`、`openai-accounts.cjs`），必须同步刷新 `configurationChangedAt = new Date().toISOString()`，确保新于引擎级 `*-defaults.json`（`v0.10.63 P2-1` 教训）；核对飞书 `/model save`、`/provider save` 与桌面端设置边界一致。

### L2.4 动态模型目录与思考强度映射
- [ ] **Codex**：`config/model-reasoning-capabilities.json` 通过 `validateRegistry()`；`CODEX_FEISHU_MODEL`、`CODEX_FEISHU_REASONING` 与 `ultra`/`persistent` 全链路打通；核对第三方 `model_catalog_url` 未以 `["none"]` 覆盖内置思考能力。
- [ ] **Claude**：官方账号与第三方渠道均走实时 `modelCapabilities`，缓存带凭据摘要与代次防串台。
- [ ] **Antigravity**：优先解析 ACP `res.configOptions` 并兼容 `availableModels`，下拉框保留「原生默认（`""`）」与 `max` 档不静默重置 `low`（`v0.10.63 P2-2`）。

### L2.5 生命周期、滚动重启与待重载闭环
- [ ] **批量重启前运行时预检**：`supervisor.cjs` 的 `restartSelectedManagedBots` 停止在线 Bot 前对称预检 `codex` / `claude` / `antigravity` 三套 CLI。
- [ ] **在途任务保护**：重启、退出、安装更新、删 Bot/空间均以 `active-runs.json` 为准，不误杀活跃对话。
- [ ] **待重载队列闭环**：配置/密钥变更后忙碌 Bot 入队，人工操作后销账，启停失败持久化 `stoppedByUpdate` 后台自愈；总览页准确区分三态提醒。

### L2.6 MCP 工具链、用户 OAuth 与历史辅助组件定位
- [ ] **跨引擎 MCP 矩阵**：`codex_browser_control`（Edge 扩展桥 `:18795`）、`cloakbrowser`（按 Bot 隔离目录）、`codex_desktop_control`、`codex_android_control`（支付/密码硬拦截）、`feishu_bridge` MCP 探针零外网副作用；`windows-store-codex.cjs` 自愈失效 `node_repl` 路径。
- [ ] **用户 OAuth 授权（`lark-user-auth.cjs`）**：校验 `desktop:authorize-lark-user` / `desktop:cancel-lark-user-auth` 授权、超时取消与子进程回收正常，不泄露用户令牌。
- [ ] **历史/辅助组件边界声明**：
  - `control-panel.mjs` / `src/control-panel/`（网页控制面板，现为独立辅助入口，核心管理已迁移至 Electron 桌面端）：变更共享模块时仍须跑 `check-control-panel-static.mjs` 保证语法与静态资源完整；
  - 根目录 `watch-codex-feishu-bridge.ps1`、`install-*-watchdog.ps1`、`start-*.ps1`、`stop-*.ps1`（独立 CLI/守护脚本）：保持 PowerShell 5.1 AST 语法通过，与桌面端受管 Bot 互斥不冲突。

### L2.7 外部 CLI 升级兼容矩阵
外部 CLI 升级极易引发协议或本地存储格式破坏，每次升级任一外部 CLI 时必须核对下表关键适配文件并重跑对应 `smoke:*` 套件：

| 外部 CLI | 当前已验证版本基线（2026-12-14） | 协议/存储高风险适配文件 | 必跑兼容验收 |
| --- | --- | --- | --- |
| **Codex CLI (`codex.exe`)** | `codex-cli 0.177.3` | `app-server-protocol.mjs`、`app-server-client.mjs`、`sqlite-store.mjs`、`sidebar-sync.mjs`、`thread-continuity.mjs` | `npm run smoke:app-server`、`npm run smoke:app-server-pool`、检查 `turn_context.effort` |
| **Claude Code (`claude`)** | `2.1.346 (Claude Code)` | `src/claude/cli-client.mjs`、`bridge-runner.mjs`、`native-sessions.mjs`、`claude-capabilities.cjs` | 实时模型探测 + 流式对话 + 图片 base64 直传 |
| **Antigravity (`agy`)** | `Antigravity ACP Server 1.5.30` | `src/antigravity/acp-client.mjs`、`bridge-runner.mjs`、`native-sessions.mjs`、`antigravity.cjs` | ACP `configOptions` 模型/强度解析 + 热池降级 + ACP 图片直传 |
| **Lark CLI (`lark-cli.exe`)** | `lark-cli version 1.0.100` | `src/feishu/lark-cli.mjs`、`src/runtime/lifecycle.mjs`、`lark-user-auth.cjs` | WebSocket 事件消费 ready 标记 + 卡片回调 + 无直连密钥回退路径 |

### L2.8 构建产物、更新安全、配置迁移与升级失败回滚 SOP
- [ ] **无损配置迁移（`data-migrations.cjs` / `capability-migration.cjs`）**：跨版本升级自动兼容老 `bot.json`、加密密钥、会话记录与代理配置。
- [ ] **未签名安装包安全说明与完整性校验**：当前 Windows 安装包为**未签名（`NotSigned`）**，因此**信任链完全依赖 GitHub Release 官方来源 + `checksums-windows.txt` / `checksums.txt` 的 SHA-256 校验**；更新器（`updater.cjs` / `update-recovery.cjs` / `linux-release-updater.cjs`）必须核验 `latest.yml` 与哈希一致且避让活跃对话。
- [ ] **升级失败 4 步回滚 SOP（强制保留）**：
  1. 确认所有 Bot `state/active-runs.json` 无活跃任务，或人工结束异常卡死的新版本桌面进程（`Codex Feishu Bridge.exe`）；
  2. 从 GitHub Release 下载**上一个已验证稳定版**安装包（并核对 `checksums-windows.txt` SHA-256，或直接使用本机保留的上一版安装器）；
  3. 静默覆盖安装上一版（`/S`，绝不删除 `%LOCALAPPDATA%\CodexFeishuBridgeDesktop` 数据目录，保留全部配置、密钥与会话）；
  4. 启动上一版桌面端并运行 `L4 第 1.5 步`，确认版本号回退、全部自启 Bot 在线、`lark-secret.bin` 100% 完好、整棵进程树内存正常。

---

## L3 — 前端交互、跨平台（Windows / Linux / macOS）与文档同步层

- [ ] **轮询/刷新保状态**：全局 10 秒轮询跳过编辑态；Bot 抽屉实时日志 3 秒刷新保留 `#log-filter-input` 输入值、光标与筛选结果（`v0.10.63 P3-1`）。
- [ ] **确认弹窗零误导 & 零无关 CSS 改动**：无实质变更不瞎弹确认；阻断项展示 `warning` 并禁用危险按钮；改动 UI 须无头截图核验零溢出、零截断。
- [ ] **跨平台验收范围明确化**：
  - **Windows（主力发布平台）**：全部 `.ps1` 通过 PowerShell 5.1 AST；打包 NSIS `.exe` / `.blockmap` / `latest.yml` + `checksums-windows.txt`，并执行 `L4` 全套实测；
  - **Linux（正式发布平台）**：由 GitHub Actions 构建并校验 `.deb` + `checksums-linux.txt` + `verify-linux-release.cjs`；无本地 Linux 机时，本机端到端项必须按四态口径如实标记为 **`未验证（仅通过 CI 构建与静态/单测验证）`**；
  - **macOS（脚本维护平台）**：核对 `prepare-mac-tools.cjs` / `verify-mac-release.cjs` 语法完整，无 macOS 真机时如实标记 **`未验证 / 不适用`**。
- [ ] **文档与版本号同步**：`apps/desktop/package.json` 与 `package-lock.json` 版本一致；新增 `apps/desktop/docs/release-<version>.md`；更新 `README.md` 与 `apps/desktop/README.md` 版本链接；架构或安全边界变更同步更新 `docs/architecture.md`、`docs/configuration-and-security.md`、`docs/troubleshooting.md`。

---

## L4 — 自动化验收与发布流水线（零硬编码路径、全仓覆盖）

### 第 1 步：一键全仓静态体检（JS 219+ 全文件 + PS1 + 增强漏 `await` + 三端 IPC/Push + 密钥防提交 + 速度红线，约 45–60 秒）

在仓库根目录（PowerShell 5.1）运行（自动读取当前目录，零写死路径）：

```powershell
$repo = (Get-Location).Path
if (-not (Test-Path (Join-Path $repo 'codex-feishu-bridge.mjs'))) {
  $repo = 'C:\Users\a\Documents\Codex\tools\codex-feishu-bridge'
}

# 1) 全仓 .ps1 PowerShell 5.1 AST 语法检查
$psFiles = Get-ChildItem -Path $repo -Filter '*.ps1' -Recurse | Where-Object { $_.FullName -notmatch '\\(node_modules|dist|out|\.git|release)\\' }
$psErrs = @()
foreach ($f in $psFiles) {
  $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$e)
  if ($e -and $e.Count -gt 0) { $psErrs += "$($f.FullName): $($e.Message -join '; ')" }
}
Write-Output "PS1_COUNT=$($psFiles.Count) PS1_ERRORS=$($psErrs.Count)"
if ($psErrs.Count) { $psErrs | Write-Error; exit 1 }

# 2) 全仓 JS/MJS/CJS 语法 + 增强漏 await + 三端 IPC/Push + 密钥防漏提交 + 速度红线
@'
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = process.argv[2];
const exts = new Set(['.js', '.mjs', '.cjs']);
const skipDirs = new Set(['node_modules', 'dist', 'out', '.git', 'release', 'tests', 'test', 'docs', 'tmp', 'coverage', '.context', 'screenshots', 'traces']);
const walk = (d, out = []) => {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (skipDirs.has(e.name)) continue;
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f, out);
    else if (exts.has(path.extname(e.name).toLowerCase())) out.push(f);
  }
  return out;
};
const rootJs = fs.readdirSync(repo, { withFileTypes: true })
  .filter((e) => e.isFile() && exts.has(path.extname(e.name).toLowerCase()))
  .map((e) => path.join(repo, e.name));
const files = [
  ...rootJs,
  ...walk(path.join(repo, 'src')),
  ...walk(path.join(repo, 'scripts')),
  ...walk(path.join(repo, 'tools')),
  ...walk(path.join(repo, 'apps', 'desktop', 'src')),
  ...walk(path.join(repo, 'apps', 'desktop', 'scripts')),
].filter((f, i, a) => fs.existsSync(f) && a.indexOf(f) === i);

let syntaxErrors = 0;
const contents = new Map();
const asyncNames = new Map();
const syncNames = new Set();
const secretLeaks = [];
const secretRes = [
  /sk-ant-api0[0-9]-[A-Za-z0-9_-]{20,}/,
  /sk-proj-[A-Za-z0-9_-]{20,}/,
  /ghp_[A-Za-z0-9]{36}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /AIzaSy[A-Za-z0-9_-]{33}/,
];
const trackedSet = new Set(
  execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' })
    .split(/\r?\n/).filter(Boolean).map((p) => path.resolve(repo, p))
);

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  contents.set(f, src);
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch {
    try { execFileSync(process.execPath, ['--input-type=module', '--check'], { input: src, stdio: 'pipe' }); }
    catch (err) { syntaxErrors++; console.error('SYNTAX:', path.relative(repo, f), String(err.stderr || err.message).slice(0, 200)); }
  }
  const rel = path.relative(repo, f);
  if (trackedSet.has(path.resolve(f))) {
    for (const rx of secretRes) {
      if (rx.test(src)) secretLeaks.push(`SECRET_PATTERN:${rel}`);
    }
  }
  for (const m of src.matchAll(/\basync\s+function\s+([A-Za-z_$][\w$]*)\s*\(/g)) asyncNames.set(m[1], rel);
  for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*async\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)) asyncNames.set(m[1], rel);
  for (const m of src.matchAll(/(?<!async\s)\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) syncNames.add(m[1]);
  for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?!async\b)(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)) syncNames.add(m[1]);
}

let missingAwait = 0;
for (const [f, src] of contents) {
  const rel = path.relative(repo, f);
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(\/\/|\*)/.test(line)) continue;
    for (const [name, decl] of asyncNames) {
      if (syncNames.has(name) || name.length < 6) continue;
      const m = new RegExp(`(?<![.\\w$])${name}\\s*\\(`).exec(line);
      if (!m) continue;
      const before = line.slice(0, m.index);
      if (/\bfunction\s+$/.test(before) || /\bawait\s+\(?\s*$/.test(before) || /\breturn\s+$/.test(before)) continue;
      const after = line.slice(m.index);
      const prop = after.match(new RegExp(`^${name}\\([^)]*\\)\\.([A-Za-z_$][\\w$]*)`));
      if (prop && !['then', 'catch', 'finally'].includes(prop[1])) {
        missingAwait++;
        console.error(`MISSING_AWAIT_PROP: ${rel}:${i + 1} ${name} (${decl}) | ${line.trim()}`);
      }
      if (new RegExp(`\\bif\\s*\\(\\s*!?\\s*${name}\\s*\\(`).test(line)) {
        missingAwait++;
        console.error(`MISSING_AWAIT_COND: ${rel}:${i + 1} ${name} (${decl}) | ${line.trim()}`);
      }
      const assign = before.match(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/);
      if (assign && !/Promise\.(?:all|race|allSettled|any)\b/.test(line)) {
        const varName = assign[1];
        if (!/Promise|Task|Pending|InFlight|Job|Run|Future/i.test(varName)) {
          for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
            const nextL = lines[j];
            if (new RegExp(`\\bawait\\s+${varName}\\b|${varName}\\.(?:then|catch|finally)\\b|Promise\\.[a-zA-Z]+\\([^)]*\\b${varName}\\b`).test(nextL)) break;
            const varProp = nextL.match(new RegExp(`(?<![.\\w$])${varName}\\??\\.([A-Za-z_$][\\w$]*)`));
            if (varProp && !['then', 'catch', 'finally'].includes(varProp[1])) {
              missingAwait++;
              console.error(`MISSING_AWAIT_VAR_PROP: ${rel}:${i + 1}->${j + 1} ${varName}=${name}() | ${nextL.trim()}`);
              break;
            }
          }
        }
      }
    }
  }
}

// 三端 IPC + Push 推送通道全校验
const mainSrc = contents.get(path.join(repo, 'apps', 'desktop', 'src', 'main', 'index.cjs')) || '';
const preloadSrc = contents.get(path.join(repo, 'apps', 'desktop', 'src', 'preload', 'index.cjs')) || '';
const rendererIpcSrc = contents.get(path.join(repo, 'apps', 'desktop', 'src', 'renderer', 'ipc.js')) || '';

const handled = new Set([...mainSrc.matchAll(/ipcMain\.handle\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
const invoked = new Set([...preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
const preloadMethods = new Set([...preloadSrc.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:\s*\([^)]*\)\s*=>\s*ipcRenderer\.invoke\(/gm)].map((m) => m[1]));
const rendererMethods = new Set([...rendererIpcSrc.matchAll(/\binvoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
const mainPush = new Set([...mainSrc.matchAll(/\.send\(\s*["'](desktop:[^"']+)["']/g)].map((m) => m[1]));
const preloadPush = new Set([...preloadSrc.matchAll(/ipcRenderer\.on\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
const preloadPushMethods = new Set([...preloadSrc.matchAll(/^\s*(on[A-Z][\w$]*)\s*:\s*\(/gm)].map((m) => m[1]));
const rendererPushMethods = new Set([...rendererIpcSrc.matchAll(/bridge\?\.(on[A-Z][\w$]*)\b/g)].map((m) => m[1]));

const ipcIssues = [
  ...[...invoked].filter((c) => !handled.has(c)).map((c) => `MISSING_HANDLER:${c}`),
  ...[...handled].filter((c) => !invoked.has(c)).map((c) => `ORPHAN_HANDLER:${c}`),
  ...[...rendererMethods].filter((m) => !preloadMethods.has(m)).map((m) => `RENDERER_MISSING_PRELOAD:${m}`),
  ...[...preloadMethods].filter((m) => !rendererMethods.has(m)).map((m) => `PRELOAD_UNUSED_IN_RENDERER:${m}`),
  ...[...mainPush].filter((c) => !preloadPush.has(c)).map((c) => `PUSH_MISSING_IN_PRELOAD:${c}`),
  ...[...preloadPush].filter((c) => !mainPush.has(c)).map((c) => `PUSH_ORPHAN_IN_PRELOAD:${c}`),
  ...[...preloadPushMethods].filter((m) => !rendererPushMethods.has(m)).map((m) => `PUSH_METHOD_UNUSED:${m}`),
  ...[...rendererPushMethods].filter((m) => !preloadPushMethods.has(m)).map((m) => `PUSH_METHOD_MISSING:${m}`),
];

// L0 未忽略敏感文件扫描
const untracked = execFileSync('git', ['-C', repo, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' })
  .split(/\r?\n/).filter(Boolean)
  .filter((p) => /(?:token|secret|key-pool|\.env(?!\.example)|credential|private.*\.pem)/i.test(p));

// L1.5 速度红线检查
const speedGuardIssues = [];
const bridgeEntrySrc = contents.get(path.join(repo, 'codex-feishu-bridge.mjs')) || '';
for (const key of ['appServerIdleTtlMs', 'antigravityIdleTtlMs', 'claudeIdleTtlMs']) {
  if (!new RegExp(`${key}:\\s*parseDurationMs\\([^\\n]*30\\s*\\*\\s*60_000`).test(bridgeEntrySrc)) {
    speedGuardIssues.push(`WARM_TTL_DEFAULT_CHANGED:${key}`);
  }
}
if (!/parallelWithCodex:\s*true/.test(bridgeEntrySrc)) speedGuardIssues.push('CARD_OPEN_NOT_PARALLEL');
const managedCardSrc = contents.get(path.join(repo, 'src', 'feishu', 'cards', 'managed-card.mjs')) || '';
if (!/card\.lastFlushAt\s*=\s*0;/.test(managedCardSrc)) speedGuardIssues.push('MANAGED_CARD_LEADING_EDGE_MISSING');
for (const hotRel of [
  path.join('src', 'feishu', 'direct-api.mjs'),
  path.join('src', 'feishu', 'cards', 'managed-card.mjs'),
  path.join('src', 'feishu', 'card-actions.mjs'),
  path.join('src', 'runtime', 'event-dispatcher.mjs'),
]) {
  const hotSrc = contents.get(path.join(repo, hotRel)) || '';
  if (/\b(?:execFileSync|execSync|spawnSync)\s*\(/.test(hotSrc)) speedGuardIssues.push(`SYNC_SUBPROCESS_IN_HOT_PATH:${hotRel}`);
}
// v0.10.65: 悬浮卡片与渠道切换防慢红线（零 MCP 探针 + 统一目录缓存 + Claude 并行拉取）
const codexRunnerForSpeed = contents.get(path.join(repo, 'src', 'codex', 'runner.mjs')) || '';
for (const [fnName, nextName] of [
  ['withConfigClient', 'resolveCodexCliVersion'],
  ['testCurrentProviderModel', 'assertCurrentProviderModelAvailable'],
]) {
  const s = codexRunnerForSpeed.indexOf(`async function ${fnName}(`);
  const e = s >= 0 ? codexRunnerForSpeed.indexOf(`async function ${nextName}(`, s + 1) : -1;
  if (s < 0 || e <= s || !/startAppServerClient\s*\([^\n]*disableMcp:\s*true/.test(codexRunnerForSpeed.slice(s, e))) {
    speedGuardIssues.push(`PROBE_MISSING_DISABLE_MCP:${fnName}`);
  }
}
const routerForSpeed = contents.get(path.join(repo, 'src', 'commands', 'router.mjs')) || '';
const valStart = routerForSpeed.indexOf('async function validateReasoningSelectionLive(');
const valEnd = valStart >= 0 ? routerForSpeed.indexOf('function modelStatusMarkdown(', valStart) : -1;
if (valStart < 0 || valEnd <= valStart || !/\bgetCachedProviderModels\s*\(/.test(routerForSpeed.slice(valStart, valEnd))) {
  speedGuardIssues.push('ROUTER_EFFORT_VALIDATION_BYPASSES_MODEL_CACHE');
}
const claudeCmdSrc = contents.get(path.join(repo, 'src', 'claude', 'commands.mjs')) || '';
if (!/Promise\.allSettled\(\s*\[\s*fetchModels\(/.test(claudeCmdSrc)) {
  speedGuardIssues.push('CLAUDE_PROVIDER_SWITCH_NOT_PARALLEL');
}
// v0.10.66: 全栈提速红线（附件免 mget + OAuth 禁 MCP + 公式 woff2 + Bot 启动零同步 WMI + 并行 MCP 探针 + UI 折叠修复）
const intakeSrc = contents.get(path.join(repo, 'src', 'attachments', 'intake.mjs')) || '';
if (/wasQueued:\s*enqueueSeq\s*>\s*0/.test(intakeSrc)) {
  speedGuardIssues.push('INTAKE_FORCES_MGET_ON_ALL_ATTACHMENTS');
}
const openaiAcctSrc = contents.get(path.join(repo, 'src', 'codex', 'openai-accounts.cjs')) || '';
if (!/mcp_servers=\{\}/.test(openaiAcctSrc)) {
  speedGuardIssues.push('OAUTH_REFRESH_MISSING_DISABLE_MCP');
}
const formulaSrc = contents.get(path.join(repo, 'src', 'feishu', 'cards', 'formula-renderer.mjs')) || '';
if (!/formulaShellHtml\(\)/.test(formulaSrc) || !/woff\|ttf/.test(formulaSrc)) {
  speedGuardIssues.push('FORMULA_RENDERER_CSS_OR_SHELL_REGRESSED');
}
if (/ownProcessStartTime\s*\(/.test(bridgeEntrySrc)) {
  speedGuardIssues.push('BRIDGE_ENTRY_SYNC_WMI_STORM');
}
const mcpHealthSrc = contents.get(path.join(repo, 'apps', 'desktop', 'src', 'main', 'services', 'mcp-health.cjs')) || '';
if (!/const servers = await Promise\.all\(/.test(mcpHealthSrc)) {
  speedGuardIssues.push('MCP_HEALTH_PROBE_SEQUENTIAL');
}
const rendererMainSrc = contents.get(path.join(repo, 'apps', 'desktop', 'src', 'renderer', 'main.js')) || '';
if (/\.view-section\.active/.test(rendererMainSrc)) {
  speedGuardIssues.push('RENDERER_DETAILS_OPEN_SELECTOR_BROKEN');
}

// L1.4 Codex 热池强制复用 & 卡片按钮短防抖红线（防 v0.10.64 already has an active writer 复发）
const poolGuardIssues = [];
const codexRunnerSrc = contents.get(path.join(repo, 'src', 'codex', 'runner.mjs')) || '';
for (const [fnName, nextName] of [
  ['prepareProviderBinding', 'sourceThreadIsBusy'],
  ['compactAppServerThread', 'withAppServerThread'],
  ['withAppServerThread', 'getAppServerGoal'],
  ['runGoalLoop', 'withConfigClient'],
  ['runCodexAppServer', 'appServerNotificationThreadId'],
]) {
  const s = codexRunnerSrc.indexOf(`async function ${fnName}(`);
  const e = s >= 0 ? codexRunnerSrc.indexOf(`function ${nextName}(`, s + 1) : -1;
  if (s < 0 || e <= s) poolGuardIssues.push(`CODEX_RUNNER_FN_MISSING:${fnName}`);
  else if (/\bstartAppServerClient\s*\(/.test(codexRunnerSrc.slice(s, e))) {
    poolGuardIssues.push(`APP_SERVER_POOL_BYPASS:${fnName}`);
  }
}
const cardActionsSrc = contents.get(path.join(repo, 'src', 'feishu', 'card-actions.mjs')) || '';
if (!/compact:\s*Object\.freeze\(\{[^}]*shortDebounce:\s*true/.test(cardActionsSrc)) {
  poolGuardIssues.push('CARD_COMPACT_MISSING_SHORT_DEBOUNCE');
}

const reg = require(path.join(repo, 'src', 'config', 'model-reasoning.cjs')).loadRegistry();
console.log(JSON.stringify({
  scannedJsFiles: files.length,
  syntaxErrors,
  asyncFuncCount: asyncNames.size,
  missingAwait,
  ipcInvokeThreeTier: { main: handled.size, preload: preloadMethods.size, renderer: rendererMethods.size },
  ipcPushThreeTier: { main: mainPush.size, preload: preloadPush.size, renderer: rendererPushMethods.size },
  ipcIssues,
  secretLeaks,
  suspiciousUntracked: untracked,
  speedGuardIssues,
  poolGuardIssues,
  reasoningRegistryVersion: reg.registryVersion,
  reasoningEntries: reg.entries.length,
}, null, 2));
if (syntaxErrors || missingAwait || ipcIssues.length || secretLeaks.length || untracked.length || speedGuardIssues.length || poolGuardIssues.length) process.exit(1);
'@ | & node - $repo
```

### 第 1.5 步：一键本机整棵进程树内存、直连覆盖率、附件体积与精确 24h 测速体检（只读，约 5 秒）

在 Windows PowerShell 5.1 中运行（零硬编码用户名、零写死 Bot 数量、纯只读零副作用）：

```powershell
$localApp = $env:LOCALAPPDATA
if ($localApp -like '*\CodexFeishuBridgeDesktop\runtime-localappdata*') {
  $localApp = Split-Path (Split-Path $localApp -Parent) -Parent
}
$installedExe = Join-Path $localApp 'Programs\Codex Feishu Bridge\Codex Feishu Bridge.exe'
$dataRoot     = Join-Path $localApp 'CodexFeishuBridgeDesktop'
$managedRoot  = Join-Path $dataRoot 'managed-bots'
$runtimeRoot  = Join-Path $dataRoot 'runtime-localappdata\CodexFeishuBridge\instances'

$installedVer = if (Test-Path -LiteralPath $installedExe) { (Get-Item -LiteralPath $installedExe).VersionInfo.ProductVersion } else { 'NOT_INSTALLED' }

# 1) 整棵进程树内存统计（桌面端 + Bridge Node + 全部 lark-cli + 配套 conhost + 递归引擎/MCP 子进程）
$allProcs = @(Get-CimInstance Win32_Process)
$childrenByParent = @{}
foreach ($p in $allProcs) {
  $ppid = [int]$p.ParentProcessId
  if (-not $childrenByParent.ContainsKey($ppid)) { $childrenByParent[$ppid] = [System.Collections.Generic.List[object]]::new() }
  $childrenByParent[$ppid].Add($p)
}
$deskProcs = @($allProcs | Where-Object { $_.Name -eq 'Codex Feishu Bridge.exe' })
$botProcs  = @($allProcs | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*codex-feishu-bridge.mjs*' })
$botPids   = [System.Collections.Generic.HashSet[int]]::new()
foreach ($bp in $botProcs) { [void]$botPids.Add([int]$bp.ProcessId) }
$larkProcs = @($allProcs | Where-Object { $_.Name -eq 'lark-cli.exe' })
$larkPids  = [System.Collections.Generic.HashSet[int]]::new()
foreach ($lp in $larkProcs) { [void]$larkPids.Add([int]$lp.ProcessId) }
$conProcs  = @($allProcs | Where-Object { $_.Name -eq 'conhost.exe' -and ($botPids.Contains([int]$_.ParentProcessId) -or $larkPids.Contains([int]$_.ParentProcessId)) })
$knownPids = [System.Collections.Generic.HashSet[int]]::new()
foreach ($p in ($deskProcs + $botProcs + $larkProcs + $conProcs)) { [void]$knownPids.Add([int]$p.ProcessId) }
$engProcs  = [System.Collections.Generic.List[object]]::new()
$queue     = [System.Collections.Generic.Queue[int]]::new()
foreach ($bp in $botProcs) { $queue.Enqueue([int]$bp.ProcessId) }
while ($queue.Count -gt 0) {
  $cur = $queue.Dequeue()
  if ($childrenByParent.ContainsKey($cur)) {
    foreach ($ch in $childrenByParent[$cur]) {
      $cpid = [int]$ch.ProcessId
      if (-not $knownPids.Contains($cpid)) {
        [void]$knownPids.Add($cpid)
        $engProcs.Add($ch)
        $queue.Enqueue($cpid)
      }
    }
  }
}

function Read-SharedLines([string]$Path) {
  $out = [System.Collections.Generic.List[string]]::new()
  try {
    $fs = [IO.FileStream]::new($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try {
      $sr = [IO.StreamReader]::new($fs, [Text.Encoding]::UTF8, $true)
      try {
        while ($null -ne ($ln = $sr.ReadLine())) { $out.Add($ln) }
      } finally { $sr.Dispose() }
    } finally { $fs.Dispose() }
  } catch {}
  return $out
}

$mb = { param($arr) [math]::Round((($arr | Measure-Object WorkingSetSize -Sum).Sum / 1MB), 1) }
$deskMb = & $mb $deskProcs; $botMb = & $mb $botProcs; $larkMb = & $mb $larkProcs; $conMb = & $mb $conProcs; $engMb = & $mb $engProcs
$residentMb = [math]::Round($deskMb + $botMb + $larkMb + $conMb, 1)

# 2) 动态自启/在线/直连覆盖率 + 精确 24h 建卡耗时 & 配置命令耗时 & 上游断流 + 附件目录累计体积
$autoStartBots = 0; $onlineBots = 0; $onlineWithSecret = 0; $missingSecretBots = @()
$cardOpenSamples = @(); $parallelHits = 0; $cmdLatencySamples = @()
$cutoff = (Get-Date).AddHours(-24)
$eofDrops24h = 0; $rate429Drops24h = 0; $timeoutDrops24h = 0
$attBytes = [int64]0; $attWorkspaces = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

if (Test-Path -LiteralPath $managedRoot) {
  foreach ($dir in Get-ChildItem -LiteralPath $managedRoot -Directory | Sort-Object Name) {
    $name = $dir.Name
    $botJson = Join-Path $dir.FullName 'bot.json'
    if (Test-Path -LiteralPath $botJson) {
      try {
        $cfg = ([Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($botJson))).TrimStart([char]0xFEFF) | ConvertFrom-Json
        if ($cfg.autoStart -eq $true) { $autoStartBots++ }
        $ws = if ($cfg.workspace) { $cfg.workspace } elseif ($cfg.workspaceDir) { $cfg.workspaceDir } else { '' }
        if ($ws -and $attWorkspaces.Add($ws)) {
          $attDir = Join-Path $ws '.codex-feishu-attachments'
          if (Test-Path -LiteralPath $attDir) {
            $attBytes += (Get-ChildItem -LiteralPath $attDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
          }
        }
      } catch {}
    }

    $pidPath = Join-Path (Join-Path (Join-Path $runtimeRoot $name) 'state') 'bridge.pid'
    $isOnline = $false
    if (Test-Path -LiteralPath $pidPath) {
      $pText = ([Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($pidPath))).Trim()
      if ($pText -match '^\d+$' -and (Get-Process -Id ([int]$pText) -ErrorAction SilentlyContinue)) { $isOnline = $true }
    }
    if ($isOnline) {
      $onlineBots++
      if (Test-Path -LiteralPath (Join-Path $dir.FullName 'lark-secret.bin')) { $onlineWithSecret++ }
      else { $missingSecretBots += $name }
    }

    $logDir = Join-Path (Join-Path $runtimeRoot $name) 'logs'
    $bridgeLog = Join-Path $logDir 'codex-feishu-bridge.log'
    if (Test-Path -LiteralPath $bridgeLog) {
      $fi = Get-Item -LiteralPath $bridgeLog
      if ($fi.LastWriteTime -ge $cutoff) {
        foreach ($line in (Read-SharedLines $bridgeLog)) {
          if ($line -match '^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)') {
            try {
              $ts = [DateTimeOffset]::Parse($Matches[1]).LocalDateTime
              if ($ts -ge $cutoff) {
                if ($line -match '"cardOpenMs":(\d+)') {
                  $cardOpenSamples += [int]$Matches[1]
                  if ($line -match '"parallelWithCodex":true') { $parallelHits++ }
                }
                if ($line -match 'command completed' -and $line -match '"durationMs":(\d+)') {
                  $cmdLatencySamples += [int]$Matches[1]
                }
                if ($line -match 'unexpected EOF|forcibly closed') { $eofDrops24h++ }
                if ($line -match '\b429\b|rate.?limit') { $rate429Drops24h++ }
                if ($line -match 'ETIMEDOUT|timed out|deadline exceeded') { $timeoutDrops24h++ }
              }
            } catch {}
          }
        }
      }
    }
    if (Test-Path -LiteralPath $logDir) {
      $yr = (Get-Date).Year
      foreach ($acp in (Get-ChildItem -LiteralPath $logDir -Filter 'antigravity-acp.log.*' -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -ge $cutoff })) {
        foreach ($line in (Read-SharedLines $acp.FullName)) {
          if ($line -match '^[IWEF](\d{2})(\d{2}) (\d{2}:\d{2}:\d{2})') {
            try {
              $ts = [DateTime]::ParseExact("$yr-$($Matches[1])-$($Matches[2]) $($Matches[3])", 'yyyy-MM-dd HH:mm:ss', $null)
              if ($ts -gt (Get-Date).AddDays(1)) { $ts = $ts.AddYears(-1) }
              if ($ts -ge $cutoff) {
                if ($line -match 'unexpected EOF|forcibly closed') { $eofDrops24h++ }
                if ($line -match 'status[= ]429|\bRESOURCE_EXHAUSTED\b') { $rate429Drops24h++ }
                if ($line -match 'deadline exceeded|context deadline|ETIMEDOUT') { $timeoutDrops24h++ }
              }
            } catch {}
          }
        }
      }
    }
  }
}

$sortedOpen = @($cardOpenSamples | Sort-Object)
$cnt = $sortedOpen.Count
$p50 = if ($cnt -gt 0) { $sortedOpen[[math]::Floor(($cnt - 1) * 0.50)] } else { $null }
$p95 = if ($cnt -gt 0) { $sortedOpen[[math]::Floor(($cnt - 1) * 0.95)] } else { $null }
$sortedCmd = @($cmdLatencySamples | Sort-Object)
$cmdCnt = $sortedCmd.Count
$cmdP50 = if ($cmdCnt -gt 0) { $sortedCmd[[math]::Floor(($cmdCnt - 1) * 0.50)] } else { $null }
$larkPerBot = if ($onlineBots -gt 0) { [math]::Round(($larkProcs.Count / [double]$onlineBots), 2) } else { 0 }

[pscustomobject]@{
  installedVersion    = $installedVer
  autoStartBots       = $autoStartBots
  onlineBots          = $onlineBots
  directApiSecrets    = "$onlineWithSecret/$onlineBots"
  missingSecretBots   = $missingSecretBots
  larkCliPerOnlineBot = $larkPerBot
  processTreeMemoryMb = [pscustomobject]@{
    desktop          = "$deskMb ($($deskProcs.Count) procs)"
    bridgeNode       = "$botMb ($($botProcs.Count) procs)"
    larkCli          = "$larkMb ($($larkProcs.Count) procs)"
    conhost          = "$conMb ($($conProcs.Count) procs)"
    residentTotalMb  = $residentMb
    activeEnginesMb  = "$engMb ($($engProcs.Count) procs)"
    grandTotalMb     = [math]::Round($residentMb + $engMb, 1)
  }
  attachmentsDiskMb   = [math]::Round($attBytes / 1MB, 1)
  recentCardOpen24h   = [pscustomobject]@{
    samples             = $cnt
    minMs               = if ($cnt -gt 0) { $sortedOpen[0] } else { $null }
    p50Ms               = $p50
    p95Ms               = $p95
    maxMs               = if ($cnt -gt 0) { $sortedOpen[$cnt - 1] } else { $null }
    parallelRatePercent = if ($cnt -gt 0) { [math]::Round(($parallelHits * 100.0) / $cnt, 1) } else { $null }
  }
  recentCommand24h    = [pscustomobject]@{
    samples = $cmdCnt
    minMs   = if ($cmdCnt -gt 0) { $sortedCmd[0] } else { $null }
    p50Ms   = $cmdP50
    maxMs   = if ($cmdCnt -gt 0) { $sortedCmd[$cmdCnt - 1] } else { $null }
  }
  upstreamDrops24h    = [pscustomobject]@{
    eofOrReset   = $eofDrops24h
    rateLimit429 = $rate429Drops24h
    timeout      = $timeoutDrops24h
  }
} | ConvertTo-Json -Depth 4
```

> **Linux 等效运行态核查参考**：`ps -eo pid,ppid,rss,comm,args | grep -E 'codex-feishu-bridge|lark-cli|codex|claude|agy'` 核对整棵进程树内存，并用 `du -sh ~/Documents/Codex/workspaces/*/.codex-feishu-attachments` 统计附件占用。

### 第 2 步：全量自动化测试、Smoke 套件与依赖审计

```powershell
# 1) 全量单测与静态校验（必须 100% 绿灯）
npm run check
npm --prefix apps/desktop run check

# 2) 仓库内置 Smoke 套件与环境诊断（涉及引擎/公式/外部 CLI 升级时必跑）
npm run smoke:app-server
npm run smoke:app-server-pool
npm run smoke:formulas
npm run doctor:json

# 3) 生产依赖高危漏洞审计（发版前评估）
npm audit --omit=dev
npm --prefix apps/desktop audit --omit=dev
```

### 第 3 步：Windows 打包构建、SHA-256 校验与打包态冒烟

```powershell
npm --prefix apps/desktop run dist:win
```
确认以下五项全部通过：
1. `apps/desktop/out/Codex-Feishu-Bridge-Setup-<version>.exe` 产出正常；
2. `checksums-windows.txt` 与 `checksums.txt` 生成且 `verify:release` 退出码 `0`；
3. 解包态运行 `Codex Feishu Bridge.exe --smoke-test` 退出码 `0`；
4. `git status` 与 `L4 第 1 步` 确认 `suspiciousUntracked: []`，无密钥或构建脏文件混入暂存区；
5. 记录本地安装包的 SHA-256 以便发版后与 GitHub Release 核对。

### 第 4 步：发版闭环顺序（先发布验绿 GitHub Release → 再用已验证产物静默升级）

1. **GitHub 同步与正式 Release 验绿**：
   - `git commit` 并 `git push origin main`；
   - 打标签 `v<version>` 并推送 `git push origin v<version>`；
   - 核验 GitHub Actions `Release Desktop Clients` 绿灯且正式 Release 资产齐全（Windows `.exe` / `.blockmap` / `latest.yml` + Linux `.deb` + 全套 `checksums*.txt`），**核对安装包 SHA-256 一致**。
   - *说明*：若在正式推送前需要本机提前试装，须明确标注为「本地预验收安装」，并在正式 Release 发布后核对 SHA-256 与云端资产完全一致。
2. **安全静默升级本机（在途任务零打断）**：
   - Windows 升级统一调用 `apps/desktop/scripts/verify-installed-upgrade.ps1`。用 `-CheckOnly` 只读查看受管实例、进程身份和在途任务。脚本自动识别 Bridge 子进程的 `LOCALAPPDATA`，从 `runtime-localappdata\CodexFeishuBridge\instances\<Bot>\state` 读取 `bridge.pid`、`bridge.lock.json` 和 `active-runs.json`。`managed-bots\<Bot>` 只保存配置，禁止用它拼接运行目录。
   - 已核实官方 Release 后，给脚本传 `-InstallerPath`、`-ExpectedVersion` 和官方校验清单中的 `-ExpectedSha256`。当前 Bot 仍有任务时，用单次隐藏计划任务 `CFB-OneShot-Upgrade-<version>` 调用同一脚本并传 `-WaitForIdleSeconds 3600`，结束后清理计划任务。保留脚本退出码和结果，禁止临时另写停机逻辑。
   - 连续两次确认同一批进程空闲，停机前复核。超时、状态损坏、身份无法验证或 Bot 拒绝退出都取消安装。升级后核实原在线 Bot 已换新进程并连续稳定 60 秒。旧版首次使用前允许尚无任务文件，须有匹配的进程及启动记录且没有会话文件。
   - Antigravity 原对话异常中断后，仅当原 Bot 进程已退出、共享租约中的原生会话 ID 匹配（旧租约须与启动时的中断记录相符）、没有原生写入进程且会话未变时，才在重新取得共享租约后恢复这一条会话。禁止按时间批量清理 `RUNNING`。
3. **升级后验活与回滚门禁**：
   - 运行 `L4 第 1.5 步` 核对：已安装版本一致、全部自启 Bot 在线、`directApiSecrets` `100%`、`larkCliPerOnlineBot ≤ 3`、整棵常驻进程树内存与 `cardOpenMs` P50 未退化、`pendingReloads = 0`；
   - 若验活失败，立即按 **`L2.8` 4 步回滚 SOP** 恢复上一稳定版；若存在其他已接入设备，同步或明确记录例外状态，不虚报同步完成。

---

## L5 — 真机端到端验收、长稳监控、故障容灾与四态报告模板

> **适用范围**：大版本发版、核心链路改动或外部 CLI 升级时必须逐项执行；日常小修至少执行 `L5.1` 核心冒烟，未执行项如实标 **`未验证`**。

### L5.1 三引擎真机端到端功能验收（Bot 在线 ≠ 能收发）
在飞书真实聊天窗口中对 **Codex / Claude / Antigravity** 逐引擎验证：
- [ ] **基础收发与流式卡片**：发送普通文本，验证建卡并行、首包直发、终态降噪折叠条（无多余红框）；
- [ ] **悬浮卡片按钮实测**：点击 `模型列表` / `渠道列表` / 思考强度按钮，验证无去重吞点击、手机端无截断、切换后真实生效（Codex 复核 `turn_context.effort` 未退化为 `none`）；
- [ ] **原生视觉防伪实测**：发送一张**不含任何文字、需要辨认颜色与空间位置的测试图**，核实三引擎均原生直收图片并答对颜色/位置（严禁 OCR 冒充）；切换第三方渠道后再发图复验一次；
- [ ] **核心控制命令实测**：实测 `/steer`、运行中 `/stop`、`/cron` 新增与删除，确认无死锁、无残留进程。
- [ ] **热会话期内 `/compact` 与卡片按钮重试实测（`v0.10.64` 专项）**：在 Codex Bot 刚聊完一轮（30 分钟热池仍保活）时，立即点击卡片「压缩」按钮，验证直接复用热池完成压缩且不报 `already has an active writer`；同时验证超过 3 秒后可在同张卡片重按「压缩」不锁死。
- [ ] **悬浮卡片渠道/强度切换提速实测（`v0.10.65` 专项）**：在飞书 Codex 卡片点击「确认切换渠道」与思考强度按钮，确认常规切换 `< 1.5s`（二次切换 `< 0.5s`）、切完后发下一条消息命中预热热池且无重复冷启动；若目标渠道为目录外新模型首切，确认先立即收到 `⏳ 正在验证目标渠道与模型可用性…` 提示并在 `< 5s` 内完成零 MCP 测活。
- [ ] **全栈提速验收（`v0.10.66` 专项）**：验证 Codex 未发言原路回切（`A → B → A`）`< 2s`（不再卡 8.8s）、发送图片/文件零多余 `mget`、含 5–10 条数学公式的长回复异步升级无超时、桌面端 20 Bot 批量冷启明显提速且 10 秒轮询不折叠展开的 `<details>`。

### L5.2 压力、突发与长期资源趋势监测
- [ ] **并发与突发**：多 Bot 同时并发对话或连续发送多张图片/消息排队时，不互相锁死、不串会话；
- [ ] **长期趋势（24h–7d）**：定期用 `L4 第 1.5 步` 对比常驻进程树内存、`larkCliPerOnlineBot`、句柄数与 `.codex-feishu-attachments` 体积趋势，发现持续单调上涨立即排查泄漏。

### L5.3 故障模拟与灾难恢复演练（大版本/架构变更必做）
- [ ] **网络与上游抖动自愈**：模拟断网重连、切换代理节点、飞书令牌过期或上游 `429`/断流，验证自动重连与回退不卡死 Bot；
- [ ] **异常断电与配置损坏恢复**：测试坏 JSON / 带 UTF-8 BOM / 缺失可选字段时的降级提示与原子回滚；
- [ ] **升级失败回滚演练**：确认按 `L2.8` 回滚 SOP 覆盖安装上一版后，20 Bot 配置、加密密钥与会话 100% 无损恢复。

### L5.4 标准化四态验收报告模板

每次向用户交付全量检查或发版验收结论时，按如下表格如实汇总：

```markdown
| 层级 / 检查项 | 检查方法 | 通过标准 | 实际结果 | 验证证据 | 状态（通过/失败/未验证/不适用） |
| --- | --- | --- | --- | --- | --- |
| L0 密钥与未忽略文件 | L4 第 1 步 | secretLeaks=0, suspiciousUntracked=0 | ... | 命令输出 | 通过 |
| L1.3 原生视觉防伪 | L5.1 无字彩图 | 正确识别颜色/位置且未走 OCR | ... | 飞书对话记录 | 通过 / 未验证（原因） |
| L1.5 整棵进程树内存 | L4 第 1.5 步 | 常驻 < 1.4GB, lark-cli ≤ 3/Bot | ... | JSON 遥测 | 通过 |
| L2.1 三端 IPC + Push | L4 第 1 步 | 85/85/85 + 4/4/4 零差异 | ... | 命令输出 | 通过 |
| L3 Linux .deb 真机 | 仅 CI 构建 | 本地无 Linux 机 | 仅 CI 绿灯 | Actions URL | 未验证（本地无 Linux 环境） |
```
