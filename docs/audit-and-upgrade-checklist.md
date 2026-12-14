# Codex Feishu Bridge 分层全量检查与升级核对规范

> **定位**：本项目在 GitHub 上的永久性质量体检与版本升级总纲（面向人类维护者与所有 AI Agent：Antigravity / Codex / Claude Code）。  
> **使用时机**：每当需要对客户端执行「全局 Bug 排查」「架构/性能优化」「新特性升级」或「发版前验收」时，**必须按 `L0 → L1 → L2 → L3 → L4` 逐层核对，禁止跳层、禁止只靠口头印象下结论**。  
> **默认红线**：
> - 做只读体检（`/plan` 或审计阶段）时，**严禁修改任何仓库源码**，所有结论必须附精确 `文件:行号` 实证。
> - 非明确要求时，**零 CSS / 视觉布局改动**，优先采用最小定点修改。

---

## 快捷触发指令（发给 AI Agent 时可直接复用）

```text
请严格按照仓库中的 docs/audit-and-upgrade-checklist.md 从 L0 到 L4 逐层检查当前客户端：
1. 先跑完静态全检（100% 生产文件语法 + PS1 AST + async 漏 await 扫描 + IPC 三端对齐 + API 返回结构核对）；
2. 逐层核查核心链路、桌面管理层、前端交互与本机运行态遥测；
3. 按 P0 / P1 / P2 / P3 分级输出带精确 file:line 实证的报告，严禁编造误报；
4. 若需要升级发版，须先出最小修复方案，获批后再执行编码、补回归测试、打包、静默升级与 GitHub 同步。
```

---

## 严重级别定义

| 级别 | 判定标准 | 发版门禁 |
| --- | --- | --- |
| **P0** | 进程崩溃/死锁、密钥明文泄露、跨 Bot/越权数据损坏、持续高强度写盘耗损硬盘、所有 Bot 无法收发消息 | **必须立即阻断修复** |
| **P1** | 高频核心链路故障（三引擎对话中断、飞书直连失败不回退、卡片按钮无响应、附件/图片无法读取、`/stop`/`/steer`/`/model`/`/provider` 失效、重启丢会话） | **必须修复后再发版** |
| **P2** | 确定性功能缺陷（桌面端配置保存被旧默认值覆盖、权限模式被忽略、模型探测漏 `await`/参数名错配、遗留接管按钮失效等） | **纳入当期或收官版清零** |
| **P3** | 轻度 UI/UX 瑕疵（自动刷新清筛选框、弹窗提示计数或阻断文案不准确、冗余确认弹窗） | **顺手清零，不留债** |

---

## L0 — 红线底线层（安全 · 数据完整性 · 进程边界 · 磁盘健康）

每一次检查与升级都必须**最先核对 L0**，一票否决：

### L0.1 凭据安全与零泄露
- [ ] **禁止明文落盘**：API Key、OAuth Token、飞书 `App Secret` 仅通过系统安全存储（Windows DPAPI / macOS Keychain / Linux Secret Service，Linux 拒绝 `basic_text` 回退）加密保存，绝不写入 `bot.json`、`config.toml`、`workspace-factory.json` 或 Git 仓库。
- [ ] **子进程环境变量隔离**：`codex-feishu-bridge.mjs` 启动读完 `FEISHU_APP_SECRET` 存入内存闭包后必须立即 `delete process.env.FEISHU_APP_SECRET`，防止泄露给 Codex / Claude / Antigravity 子进程及终端命令。
- [ ] **日志与报错脱敏**：检查 `src/logging/`、`apps/desktop/src/main/services/bot-logs.cjs`、`provider-setup.cjs`、`claude-providers.cjs`，确保 HTTP 错误体与日志输出已脱敏密钥与 Bearer Token。
- [ ] **本机代理鉴权**：`apps/desktop/src/main/services/protocol-proxy.cjs` 仅监听 `127.0.0.1`，校验 `Origin` 拒绝跨站请求并使用 `crypto.timingSafeEqual` 比对 Bearer 密钥。

### L0.2 权限边界与主用户归属
- [ ] **权限模式不被静默降级或越权**：新建/编辑 Claude Bot（`claude-bots.cjs` / `bot-config-editor.cjs`）和 Antigravity Bot（`antigravity.cjs`）时，用户勾选的 `manual` / `default` / `plan` 等审批模式必须真实落盘并透传到 `supervisor.cjs`，严禁硬编码成完全授权（`v0.10.63 P2-4` 教训）。
- [ ] **Owner 鉴权全覆盖**：卡片按钮回调、`/delete`、跨 Bot 私聊共享会话均需同时校验 `openId` 与 `unionId`（`on_*`），防止群聊非主用户触发敏感操作。
- [ ] **删除与清理白名单**：`/delete` 必须经过两步快照确认（`/delete` → `/confirm delete`）并校验符号链接不越界；安全缓存清理（`safe-cache-cleaner.cjs`）严格限制在白名单子目录内，绝不触碰配置、凭据、会话与工作区。

### L0.3 原子落盘、并发锁与单实例防护
- [ ] **原子写与回滚**：所有 `bot.json`、`config.toml`、`claude-providers.json`、`sessions.json`、`features.json` 写入必须走「临时文件 → 校验 → 原子 `renameSync` → 失败回滚」。
- [ ] **UTF-8 BOM 容错**：Windows PowerShell 或外部编辑器可能写入 UTF-8 BOM（`\uFEFF`），所有配置文件 `JSON.parse` / `TOML.parse` 入口均需 `.replace(/^\uFEFF/, "")`。
- [ ] **跨进程锁与单实例验活**：Windows 上 `bridge-process-identity.cjs` 必须校验 PID + 进程名 + 入口脚本 + 进程创建时间（防 PID 复用误杀）；跨 Bot 共享会话租约（`shared-sessions.mjs` / `native-lock.cjs` / `account-lock.cjs`）超时和异常释放完整。

### L0.4 磁盘写放大与进程泄漏防护
- [ ] **日志/状态写入节制**：确认 Bridge 自身与桌面端无“每次增量全量重写大日志”的写放大逻辑；实时状态文件（`active-runs.json`、`seen-events.json`）保持紧凑有界。
- [ ] **子进程树干净清理**：`lifecycle.mjs`、`process-runner.mjs`、`supervisor.cjs` 退出时能递归回收子进程树（Windows `taskkill /T /F`），不留僵尸 `node.exe` / `lark-cli.exe` / `agy.exe` / `claude.exe` / `codex.exe`。

---

## L1 — 飞书日常对话核心链路层（Codex / Claude / Antigravity 三引擎统一）

检查用户在飞书聊天窗口里的真实端到端体验：

### L1.1 飞书接入、直连加速与降级
- [ ] **直连 HTTPS API（`src/feishu/direct-api.mjs` + `src/feishu/lark-cli.mjs`）**：
  - `tenant_access_token` 单飞（single-flight）缓存与过期前自动续期；
  - `401`/令牌失效自动单次刷新，`429` 退避重试，瞬时网络抖动仅对幂等操作重试；
  - 无直连密钥或非 Bot 身份自动平滑回退 `lark-cli.exe`，绝不阻断消息回复；
  - 二进制/JSON/无后缀资源下载按真实内容处理，不误把 `.json` 附件当成飞书错误 JSON（`v0.10.60` 教训）。
- [ ] **事件分发与抗重放**：`event-dispatcher.mjs`、`seen-events.mjs`、`event-replay-guard.mjs`、`recalled-messages.mjs` 正确处理重启后旧消息宽限窗口、重复事件去重与撤回消息忽略。
- [ ] **可选监听子进程自愈**：`card.action.trigger`、文档评论、机器人菜单等附加消费进程意外退出后具备指数退避自愈（2s–60s），且不产生重复关闭回调。

### L1.2 实时卡片、公式渲染与按钮交互
- [ ] **首包直发与节流刷卡（`managed-card.mjs` / `run-card.mjs`）**：首包 Leading-Edge 立即发出（无 400ms 空等）；流式刷卡 Promise 链使用 `.catch(() => {}).then(...)` 防止单次失败毒化后续更新；终态严格遵守飞书 Card 2.0 28 KB 字节预算与 UTF-16 安全截断（不劈裂 Emoji 代理项）。
- [ ] **终态卡片降噪规则**：任务完成后的普通回复卡片底部仅保留单条蓝色折叠条（`**N 个步骤已完成**`，最多保留最近 20 条明细），不在普通回复底部自动展开红色报错卡片。
- [ ] **Markdown 与公式排版（`primitives.mjs` / `formula-renderer.mjs`）**：列表下缩进引用、窄表格、围栏代码块、`file:///` 路径与 KaTeX/Playwright 公式异步升级正常；公式临时 PNG 必须在 `finally` 中清理且浏览器有空闲自动关闭定时器。
- [ ] **悬浮卡片按钮与交互表单（`action-cards.mjs` / `card-actions.mjs` / `synthetic-events.mjs`）**：
  - 合成事件 `event_id` 必须带唯一前缀（`synthetic_*`），绝不与原始 `card.action.trigger` 的 `event_id` 撞车导致按钮点击被去重吞掉（`v0.10.57` 教训）；
  - Card 2.0 `form` 提交按钮严格符合飞书规范（`form_action_type: "submit"`，不写冲突 `behaviors`）；
  - 手机端思考强度按钮采用对称分排（`2+2` / `3+2` / 满宽行），防止按钮文字截断；
  - ⚡ 快捷操作面板「停止」按聊天维度生效，运行卡片「停止」精准对应当前 run。

### L1.3 附件、图片与多模态原生直传
- [ ] **无后缀文件魔数识别（`src/feishu/attachments.mjs`）**：飞书直连下载的无后缀图片/音视频/PDF 自动读取文件头魔数补齐真实扩展名与 `mimeType`；文件消息里的无后缀图片自动晋升为视觉图片。
- [ ] **三引擎视觉通道直通与降级（`src/attachments/vision-guard.mjs`）**：Codex（`localImage`）、Claude（base64 `image`）、Antigravity（ACP `image`）按真实魔数 MIME 原生直收图片，防假扩展名报错；单附件下载失败使用 `Promise.allSettled` 保留同批次兄弟附件。
- [ ] **纯附件暂存与 `/steer` 竞态**：纯图片/文件先静默暂存，后续普通消息或 `/steer` 原子认领；`/clearqueue` 推进代次（`steer-generation.mjs`）并清理未消费附件。

### L1.4 三引擎执行器、热保活与命令对齐
- [ ] **30 分钟热会话保活与内存上限**：Codex / Claude / Antigravity 统一保持 30 分钟空闲热会话，单 Bot 最多 1 个热会话；Antigravity 后台观察空闲退出后平滑降级入热池（`demoteBackgroundToWarm`），不反复冷启动；切换模型/渠道/权限模式或 `/new`/`/reset` 时必须立即退休旧热进程。
- [ ] **斜杠命令全覆盖**：验证 `/help`、`/status`、`/now`、`/context`、`/list`、`/switch`、`/new`、`/reset`、`/rename`、`/delete`+`/confirm delete`、`/model [list|refresh|save|clear|effort]`、`/effort`、`/provider [list|save|clear]`、`/steer`、`/stop`、`/clearqueue`、`/compact`、`/cron`、`/goal`（Codex）、`/mode`（Antigravity）以及原生 Skill 透传（`parser.mjs`）。
- [ ] **长任务空闲超时（无总时长硬顶）**：三引擎统一响应 `CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS`（默认 60 分钟，可设 120/240 分钟或 0 关闭），仅连续无进展超时才中止；Claude 超过 3 分钟无新流式事件只提示不强杀。
- [ ] **跨渠道/跨模型平滑切换**：跨渠道切换正确执行上下文承接或无损回切；切模型未显式指定强度时自动适配新模型支持的最高兼容档位（`pickCompatibleEffort`）；第三方中转 `upstream_error` 准确分类提示。

---

## L2 — 桌面客户端与三引擎跨层契约层（历史 P2 最高发区域）

升级或审查桌面客户端时，**以下 7 项必须逐条硬查**：

### L2.1 IPC 三端对齐与入参/返回结构契约
- [ ] **Invoke IPC 1:1 校验**：`apps/desktop/src/main/index.cjs`（`ipcMain.handle`）↔ `apps/desktop/src/preload/index.cjs` ↔ `apps/desktop/src/renderer/ipc.js` 零缺失、零孤儿。
- [ ] **Push IPC 1:1 校验**：主进程 `webContents.send` / `event.sender.send` ↔ `preload` `ipcRenderer.on` 零断链。
- [ ] **入参键名与返回形状核对**：抽查/全查所有 `await api.<method>(...)` 调用点的**入参字段名**与**返回值解构**，严防如下历史缺陷：
  - 入参键错配：`bot-drawer.js` 传 `{ providerId }` 而后端只认 `raw.id`（`v0.10.63 P2-2`）；
  - 返回类型错配：后端返回数组而前端读 `preview?.bots || preview?.adoptable`（`v0.10.63 P2-5`）；
  - 提示字段错配：后端返回 `referencedBots`/`blockers` 而前端读 `affectedBots`，或后端未返回 `discardedCount`（`v0.10.63 P3-2/P3-3`）。

### L2.2 全仓 `async function` 漏写 `await` 检查
- [ ] 运行 L4 静态扫描脚本，确认全仓所有 `async function` 调用点不存在「未 `await` 直接访问 `.prop`」「未 `await` 放进 `if (...)`」「未 `await` 当同步值赋给变量」的问题（`v0.10.63 P2-3`：`claude-providers.cjs:123` 漏写 `await inspectClaudeRuntime` 教训）。

### L2.3 多配置源优先级与时间戳同步
- [ ] 检查所有写入 `bot.json` 的路径（单 Bot 编辑 `bot-config-editor.cjs`、Claude 批量分配 `claude-bots.cjs`、Antigravity 批量分配 `antigravity.cjs`、账号切换 `openai-accounts.cjs`）：凡修改了渠道/模型/思考强度，**必须同步刷新 `configurationChangedAt = new Date().toISOString()`**，确保新于引擎级 `*-defaults.json`（`v0.10.63 P2-1` 教训）。
- [ ] 检查飞书内 `/model save`、`/provider save` 与桌面端设置互相覆盖的边界行为一致。

### L2.4 动态模型目录与思考强度映射
- [ ] **Codex**：`config/model-reasoning-capabilities.json` 通过 `validateRegistry()` 校验；`CODEX_FEISHU_MODEL`、`CODEX_FEISHU_REASONING` 与 `ultra`/`persistent` 全链路打通。
- [ ] **Claude**：官方账号与第三方渠道探测均正确使用实时 `modelCapabilities`；模型列表缓存带凭据摘要与代次防串台。
- [ ] **Antigravity**：桌面端与 Bridge 均优先解析 ACP `res.configOptions`（拆分 `model` 与 `thought_level`）并兼容扁平 `availableModels` 后缀推导；下拉框始终保留「原生默认（`""`）」与 `max` 等真实档位，绝不把当前有效配置静默重置为 `low`（`v0.10.63 P2-2` 教训）。

### L2.5 生命周期、滚动重启与待重载闭环
- [ ] **批量重启前运行时预检**：`supervisor.cjs` 的 `restartSelectedManagedBots` 必须在停止任何在线 Bot 前，对称预检 `codex`、`claude`、`antigravity` 三套 CLI 运行时可用性（`v0.10.63` 加固）。
- [ ] **在途任务保护（Active-Run Guard）**：安全重启、退出客户端、安装更新、删除 Bot/空间均以 `active-runs.json` 的 `runs` 条目为准，绝不误杀在途对话。
- [ ] **待重载队列闭环**：配置变更/换密钥/直连密钥开关后，忙碌 Bot 自动入队待重载，人工启停/重启/删除后自动销账，停后启失败持久化 `stoppedByUpdate` 并在后台恢复重试；总览页区分「失败待重试」「忙碌待重载」「后台待应用」。

### L2.6 外部工具链与 MCP 治理
- [ ] **跨引擎 MCP 矩阵与隔离**：`codex_browser_control`（Edge 扩展桥 `:18795`）、`cloakbrowser`（按 Bot 自动隔离 `PLAYWRIGHT_MCP_USER_DATA_DIR`）、`codex_desktop_control`、`codex_android_control`（严格支付/银行/密码硬拦截）、`feishu_bridge` MCP 探针无副作用且零外网消费。
- [ ] **Windows Store Codex 自愈**：`windows-store-codex.cjs` 自动修复失效的 `WindowsApps\OpenAI.Codex_*` `node_repl` 路径且写入前经 `TOML.parse` 校验。

---

## L3 — 前端交互体验、兼容性与文档同步层

- [ ] **轮询/自动刷新保状态**：全局 10 秒后台轮询跳过抽屉/向导/弹窗/表单编辑态；Bot 抽屉实时日志 3 秒自动刷新保留 `#log-filter-input` 输入值、光标位置与过滤结果（`v0.10.63 P3-1` 教训）。
- [ ] **确认弹窗零误导**：无实质变更（如隔离空间 `0 新增 / 0 更新`）直接提示无需操作；存在阻断项时在确认弹窗明确展示 `warning` 并通过 `disabledReason` 禁用危险提交按钮。
- [ ] **零无关视觉改动**：除明确 UI 需求外，不修改 CSS/设计令牌；如改 UI，需无头截图核验零溢出、零截断。
- [ ] **跨平台与脚本语法**：全部 `.ps1` 通过 Windows PowerShell 5.1 AST 解析；路径拼接使用 `path.join` / 跨平台比较处理大小写与长路径前缀 `\\?\`。
- [ ] **文档与版本号同步**：
  - `apps/desktop/package.json` 与 `apps/desktop/package-lock.json` 版本号一致；
  - 新增 `apps/desktop/docs/release-<version>.md`；
  - 更新 `README.md` 与 `apps/desktop/README.md` 的版本导航链接；
  - 若架构、命令或安全边界有变，同步更新 `docs/architecture.md`、`docs/configuration-and-security.md`、`docs/troubleshooting.md`。

---

## L4 — 升级前/后标准验收流水线（可直接复制执行）

### 第 1 步：一键全仓静态体检（只读，约 35 秒）

在仓库根目录（PowerShell 5.1）运行：

```powershell
$repo = 'C:\Users\a\Documents\Codex\tools\codex-feishu-bridge'

# 1) 全仓 .ps1 PowerShell AST 语法检查
$psFiles = Get-ChildItem -Path $repo -Filter '*.ps1' -Recurse | Where-Object { $_.FullName -notmatch '\\(node_modules|dist|out|\.git|release)\\' }
$psErrs = @()
foreach ($f in $psFiles) {
  $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$e)
  if ($e -and $e.Count -gt 0) { $psErrs += "$($f.FullName): $($e.Message -join '; ')" }
}
Write-Output "PS1_COUNT=$($psFiles.Count) PS1_ERRORS=$($psErrs.Count)"
if ($psErrs.Count) { $psErrs | Write-Error; exit 1 }

# 2) 全仓生产 JS/CJS/MJS 语法 + async 漏 await + IPC 三端对齐 + 能力表校验
@'
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = process.argv[2];
const exts = new Set(['.js', '.mjs', '.cjs']);
const skip = new Set(['node_modules', 'dist', 'out', '.git', 'release', 'tests', 'test', 'docs', 'tmp']);
const walk = (d, out = []) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f, out);
    else if (exts.has(path.extname(e.name).toLowerCase())) out.push(f);
  }
  return out;
};
const files = [path.join(repo, 'codex-feishu-bridge.mjs'), ...walk(path.join(repo, 'src')), ...walk(path.join(repo, 'apps', 'desktop', 'src'))]
  .filter((f, i, a) => fs.existsSync(f) && a.indexOf(f) === i);

let syntaxErrors = 0;
const contents = new Map();
const asyncNames = new Map();
const syncNames = new Set();
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  contents.set(f, src);
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch {
    try { execFileSync(process.execPath, ['--input-type=module', '--check'], { input: src, stdio: 'pipe' }); }
    catch (err) { syntaxErrors++; console.error('SYNTAX:', path.relative(repo, f), String(err.stderr || err.message).slice(0, 200)); }
  }
  for (const m of src.matchAll(/\basync\s+function\s+([A-Za-z_$][\w$]*)\s*\(/g)) asyncNames.set(m[1], path.relative(repo, f));
  for (const m of src.matchAll(/(?<!async\s)\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) syncNames.add(m[1]);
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
      if (/\bfunction\s+$/.test(before) || /\bawait\s+\(?\s*$/.test(before)) continue;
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
    }
  }
}

const mainSrc = contents.get(path.join(repo, 'apps', 'desktop', 'src', 'main', 'index.cjs')) || '';
const preloadSrc = contents.get(path.join(repo, 'apps', 'desktop', 'src', 'preload', 'index.cjs')) || '';
const handled = new Set([...mainSrc.matchAll(/ipcMain\.handle\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
const invoked = new Set([...preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
const missingHandlers = [...invoked].filter((c) => !handled.has(c));
const orphanHandlers = [...handled].filter((c) => !invoked.has(c));

const reg = require(path.join(repo, 'src', 'config', 'model-reasoning.cjs')).loadRegistry();
console.log(JSON.stringify({
  prodJsFiles: files.length,
  syntaxErrors,
  asyncFuncCount: asyncNames.size,
  missingAwait,
  ipcHandled: handled.size,
  ipcInvoked: invoked.size,
  missingHandlers,
  orphanHandlers,
  reasoningRegistryVersion: reg.registryVersion,
  reasoningEntries: reg.entries.length,
}, null, 2));
if (syntaxErrors || missingAwait || missingHandlers.length || orphanHandlers.length) process.exit(1);
'@ | & node - $repo
```

### 第 2 步：全量自动化测试（必须 100% 绿灯）

```powershell
npm run check
npm --prefix apps/desktop run check
```

### 第 3 步：Windows 打包构建与打包态冒烟

```powershell
npm --prefix apps/desktop run dist:win
```
确认以下四项全部通过：
1. `apps/desktop/out/Codex-Feishu-Bridge-Setup-<version>.exe` 产出正常；
2. `checksums-windows.txt` 与 `checksums.txt` 生成且 `verify:release` 退出码 `0`；
3. 解包态运行 `Codex Feishu Bridge.exe --smoke-test` 退出码 `0`；
4. `git status` 确认无未预期的临时文件、密钥或构建脏文件混入暂存区。

### 第 4 步：安全静默升级与本机实测验收

1. **检查在途任务**：读取所有受管实例 `state/active-runs.json` 的 `runs` 字段；**若当前对话所在 Bot 处于活跃状态，严禁直接强杀**，必须注册单次隐藏计划任务（`CFB-OneShot-Upgrade-<version>`）在回复送达且活动任务归零后执行静默安装（`/S`）与自动拉起。
2. **升级后验活**：
   - 已安装程序版本（`FileVersionInfo.ProductVersion`）与目标版本一致；
   - `20/20`（或本机全部开启自启的）受管 Bot 全部在线且无异常崩溃重启；
   - 进程总内存占用在合理基线内（无泄漏、无多余僵尸进程）；
   - 本机配置目录、加密密钥（`lark-secret.bin`）、会话记录与工作区 100% 保留无损。

### 第 5 步：GitHub 全目标同步（对齐 `AGENTS.md`）

1. `git commit` 并 `git push origin main`；
2. 打标签 `v<version>` 并推送 `git push origin v<version>`，创建/核验对应的 GitHub Release 资产（含安装程序与校验文件）；
3. 若存在其他已接入设备，同步或明确记录例外状态，不虚报同步完成。
