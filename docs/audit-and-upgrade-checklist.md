# Codex Feishu Bridge 分层全量检查与升级核对规范（L0–L5 终极版）

<a name="core-principles"></a>

## 核心原则

**最高设计准则（P0）**　先固定模型、通用 API、CLI、接入协议、飞桥和平台六层证据。所有用户入口都按[原文交付与计划确认契约](native-input-contract.md)验收，覆盖普通、追加、插问、计划、修改、追问、确认、回顾、差异、定时与文档评论。禁止飞桥自写角色、工具、行为和输出格式提示词。以原生字段选择模式，权限、审批和隔离独立校验。只有已核验的原生事件能创建追问或审批。规划属于原会话，只有插问走临时分支。核验 H93 时禁止整份复制确认、重新打开旧的隔离规划或因模式不可用改发普通命令。详见[可复现的对照核验](native-regression-guide.md)。

新增任何限制，评审记录必须写明来源分类 A–H、官方或接口证据、用户是否显式设置、不可避免的原因、无损替代选择及正反回归。无依据的自加限制列为缺陷。来源待查不得写成原生要求。执行时以当次用户授权为边界，本地审计不包含发布、安装、提交代码、切换账号或操作其他设备。

**P0 升级范围以本次用户指令为准。** 默认只更新当前设备并同步 GitHub。「本地和远程同步」中的远程指 Git 远端 `origin/main` 和本次所需的 GitHub Release。仅当用户明确指定其他设备时，才连接、检查或操作该设备。以往的多机部署记录不扩大本次范围。默认流程不探测旧电脑、不要求开机、不等待上线，也不将其列为未完成项。详见[项目规则](../AGENTS.md#release-and-device-synchronization)。

**P0 执行权限必须按主人选择跨版本保留。** 分别核对每个 Bot 的授权、身份范围、启动参数和原生会话回报。线上、离线、已排队和恢复中的 Bot 均纳入。不得静默提权或降权。未设置的字段沿用原生配置。新建预选只影响之后打开的创建表单。升级、重启、切换模型、编辑名称或恢复队列都不能改变授权。回报不符时明确提示，不能代答审批或重放任务。权限回归按 [H102](native-regression-guide.md#execution-settings) 验收。

**P0 用户提示词原生、完整、无损透传。** 主人身份和私聊范围已确认后，飞桥只解析明确的操作语法。用户正文不按主题、关键词或疑似凭据拒绝、替换、折叠、概括或截断。能否回答、如何回答由原生引擎和模型决定。完整提交输入不授予工具权限。

**P0 已授权主人私聊不得擅自缩减原生能力。** 以实际使用的 CLI 版本、接入协议、同账号、同模型、同权限和同一输入为对照。原生能接收的内容不在飞桥新增默认字数、张数、字节、并发、工具或总时长拦截。保留用户设置、原生审批、群聊隔离、单写者、危险操作确认及运行时无法构建的载荷边界。新增约束必须写出来源、可重放证据、替代方式和实际提交状态。不可把适配策略标成原生限制。

**P0 最高设计原则是对齐实际接入的原生 CLI。** 飞桥负责接收、核验、路由和展示。先单独测同版本 CLI 的同一入口，再比较飞桥。能交原件就按原生协议交原件，能交原生引用就保留引用。其余提供原件路径，能否读取由引擎及权限决定。不得为弥补接口限制擅自提取文字、转写、转码、OCR、摘要、拼入正文或增加工具权限。用户明确要求的内容处理由 Agent 完成。所有附件入口都要通过 H89-01 至 H89-04 后才能发版。

**P0 附件逐件核对，禁止静默丢件和误报。** 已授权的主人私聊中，对每一份选中且核验有效的附件，按当前客户端、接口、模型、渠道和用户设置使用可用的原生输入能力。只有路径时不得声称已发送原件。明确说明未提交或未确认的项目、原因和可行替代方式。见[逐件验收](#attachment-delivery)。

**原生、完整、极速、稳定。** 飞桥优先调用各引擎的原生能力，负责把用户的请求准确送达，并把进度和结果尽快呈现在飞书里。**安全、数据完整性和用户授权是前提，任何一项不满足都按 L0 拦截。**

1. **原生能力优先**　用相同的版本、模型、账号、渠道与权限对照同一操作。优先调用原生接口。需要适配时，写清飞桥做了什么、与原生有什么差别。不得擅自缩减能力或扩大权限。
2. **功能完整性**　核对文字、图片、文件、上下文和结果是否完整，是否交给了正确的 Bot、会话和任务。重试不得漏件、串话或重复执行。
3. **极致响应速度**　从点击到反馈，从引擎输出到屏幕可见，从任务结束到结果交付，逐段测量。只减少多余等待，保留必要的校验、回执和恢复能力。
4. **稳定性与可靠性**　断网、重连、取消和重启后核对任务是否真正受理。状态不明时先查证，避免重复提交。升级时保护在途任务，保持已停用的 Bot 处于停用状态。
5. **原生兼容性**　分别验证三种引擎。CLI 升级后复查协议、权限、会话续接和工具行为。原生接口新增所需能力时，先做对照测试，通过后再替换旧适配。
6. **交互体验**　用户应能看懂操作针对哪个会话、哪些文件已选、任务到了哪一步、下一步能做什么。只展示有依据的进度，失败时说明影响与重试方式。
7. **可维护性与可验证性**　把官方依据、接入代码、实际操作和回归用例对应起来。区分本地模拟、真实引擎和飞书真机结果，缺少证据就标「未验证」，同步更新相关文档。

判断某个按钮能做什么，先看[能力来源与接入边界](architecture.md#native-integration)。排查慢响应时，按[用户实际等待的八个环节](#latency-checks)定位，再对照基线。

## 适用范围与执行红线

> **定位**：本项目在 GitHub 上的永久性、系统级质量体检与版本发版总纲（面向人类维护者与所有 AI Agent：Antigravity / Codex / Claude Code）。  
> **使用时机**：每当需要对客户端执行「全局 Bug 排查」「速度/内存体检」「外部 CLI 升级兼容评估」「新特性升级」或「发版前验收」时，**必须按 `L0 → L1 → L2 → L3 → L4 → L5` 逐层核对，禁止跳层、禁止口头拍胸脯**。  
> **执行红线**：
> - 做只读体检（`/plan` 或审计阶段）时，**严禁修改任何仓库源码**，所有结论必须附精确 `文件:行号` 或命令实证。
> - 非明确 UI 需求时，**零 CSS / 视觉布局改动**，优先采用最小定点修改。

---

## 常见故障的验收目标

**两张表各有至少 95% 的适用场景经实测通过，且所有适用的 P0、P1 均通过，才算达标。** 先用 [L5.5 历史回归表](#history-cases) 对照已发生的问题，再按 [L5.6 故障演练表](#scenario-cases) 检查并发、断网、数据恢复和升级等组合情况。按 [L5.7](#coverage-score) 计算并复核。

这个比例只描述本次版本在约定场景中的表现。要判断能否发现至少 95% 的常见故障，还要用 [L5.7 的历史故障回放](#coverage-score) 独立验证。新增条目、同一测试反复通过、构建成功或 Bot 显示在线，都不能代替回放。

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
1. 记录目标提交、客户端和 CLI 版本、平台、引擎、渠道及本次范围，按 L5.5–L5.7 列出场景编号和不适用依据。
2. 按 L0–L3 检查安全、对话、桌面与兼容性，再运行 L4 静态检查、运行态统计和适用测试，按 L5 做真机验收及隔离演练。只读检查不触发实际操作，无法执行的项目记未验证。
3. 按编号给出四态结论、证据和未验证原因。分列历史回归、故障演练和 P0/P1 的通过数、分母与缺口，说明是否达到 95% 目标。
4. 检查本身不执行发布、安装或回滚。已授权发版时按 L4 第 4 步执行，完成后补录升级结果和真机终验。
```

### 模板 B：专项测速、整棵进程树内存与慢响应只读归因

```text
请严格按照 docs/audit-and-upgrade-checklist.md 的 L1.5 与 L4 第 1.5 步做一次只读测速、内存与慢响应归因：
1. 运行 L4 第 1.5 步脚本，采集当前版本、待重载数、进程树内存与句柄、在线 Bot 的 lark-cli 均值、直连配置文件覆盖率、工作区附件占用、近 24h cardOpenMs 分布与上游错误日志行数；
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

- [ ] **升级前后逐项核对执行权限（H102）**　在停机前读取所有受管 Bot、创建预选、主人归属和未完成队列，写入权限摘要。迁移提交前、恢复前与安装后重新核对。数据缺失或不一致须定位原因并停止受影响的操作。不得用安装默认值修复。旧版没有摘要时记录证据缺口，保留原配置。
- [ ] **验证实际授权**　从只读、有审批的旧会话和明确完全执行的会话分别测试新建、恢复、空闲重载、计划和本人私聊插问。把保存值、进程参数、原生回报、实际工具效果和审批次数分列。回报缺失标记未核实。不得凭在线或保存成功判定免审批。

### L0.1 凭据安全、零明文与 Git 密钥防提交
- [ ] **禁止明文落盘**：API Key、OAuth Token、飞书 `App Secret` 仅通过系统安全存储（Windows DPAPI / macOS Keychain / Linux Secret Service，Linux 拒绝 `basic_text` 回退：`secure-storage.cjs:14`）加密保存，绝不写入 `bot.json`、`config.toml`、`workspace-factory.json` 或 Git 仓库。
- [ ] **子进程环境变量隔离**：`codex-feishu-bridge.mjs` 读取 `FEISHU_APP_SECRET` 存入内存闭包后必须立即 `delete process.env.FEISHU_APP_SECRET`，防止泄露给 Codex / Claude / Antigravity 子进程及终端命令。
- [ ] **日志与报错脱敏**：检查 `src/logging/`、`bot-logs.cjs`、`provider-setup.cjs`、`claude-providers.cjs`，确保 HTTP 错误体与日志输出已脱敏密钥与 Bearer Token。
- [ ] **本机代理鉴权**：`protocol-proxy.cjs` 仅监听 `127.0.0.1`，校验 `Origin` 拒绝跨站请求（`protocol-proxy.cjs:131-138`）并使用 `crypto.timingSafeEqual` 比对 Bearer 密钥。
- [ ] **`.gitignore` 与提交前密钥门禁**：确认 `.gitignore` 覆盖 `.env*`、`**/bridge-token.js`、`**/bridge-token.local.js`、`**/*key-pool*.json`、`**/*router-state*.json`、`auth.json`、`config.toml`；每次发版前必须通过 `L4 第 1 步` 的未忽略敏感文件与明文密钥自动扫描，绝不裸跑 `git add .` 把本机令牌带进 GitHub。

### L0.2 权限边界、群聊触发、工具策略与 Prompt Injection 防护
- [ ] **输入与授权分开验证**。在隔离环境使用合成字段和随机假密钥，对照收到的消息与原生请求的实际文字。记录协议、版本、字节数和逐字比对结果。回放多行、首尾空白、缩进、表情、URL、@、代码、超长输入和失败回执。任何长度限制须给出平台文档或同版 CLI 边界实测，并说明是否已提交及无损替代方式。群聊、跨 Bot、工具审批、危险操作确认及 Git 密钥检查必须独立通过。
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
  - 取正式包实际 `larkJsonWithData`，回放同一条 `PATCH /open-apis/im/v1/messages/om_…` 请求。分别记录直连调用、命令行启动、网络往返和手机可见时间。不能以本地预演估算真实端到端用时。
- [ ] **事件分发与抗重放**：`event-dispatcher.mjs`、`seen-events.mjs`、`event-replay-guard.mjs`、`recalled-messages.mjs` 正确处理重启宽限窗口、重复事件去重与撤回消息忽略。
- [ ] **可选监听子进程自愈**：`card.action.trigger`、文档评论、机器人菜单等附加消费进程意外退出后具备指数退避自愈（2s–60s），且不产生重复关闭回调。

### L1.2 实时卡片、公式渲染与按钮交互
- [ ] **模型、权限和回执（v0.10.90）**。按 H90-01 至 H90-06 检查实际 CLI 和桌面启动参数。跨账号、跨线程和取消后的请求不获批。记录恢复次数、提交次数和步骤终态，区分原生重试与飞桥重发。空列表、权限、额度与模型繁忙分别核对。
- [ ] **插问续接和工具步骤（v0.10.88）**。按 H88-01 至 H88-04 分开核对原生线程、本轮新增输入、上游完整上下文与卡片。工具按会话、轮次和调用标识隔离。只显示收到的步骤，不从文字猜工具，不因展示扩大权限。
- [ ] **原生能力与限制对照**。按[命令及输入矩阵](native-capability-matrix.md)逐一比对声明、实际路由、原始文字、文件字节、CLI 和上游回执。H86-06 至 H86-09 分开核验私聊、群聊、跨会话、原件被替换、显式配置和兼容回退。命令清单匹配比例只用于路由，不得作为端到端通过率。
- [ ] **多路插问与追加（v0.10.86）**。主人私聊在同一主任务上并发插问、回顾，分开检查按编号取消、清单与历史。让旧进度卡晚到、问题逆序完成。另走三引擎 `/steer` 连续追加，逐条核对原任务和顺序。独立请求持续有进展不能按总用时中止。测试关闭空闲计时与静默超时。按 H86-01 至 H86-05 记录模拟、回环和真机范围。
- [ ] **卡片回调时序（v0.10.80）**。从 `createCardActionHandler` 发送失败提交、移除、立即重试和重复事件，三引擎使用模拟飞书与上游回放。以模型收到的输入和请求次数验收。快速翻页、取消重开需经过实际防重复检查。单测直接调用表单处理函数无法覆盖外层回调。
- [ ] **普通暂存与连续插问（v0.10.79）**。三个引擎分别从主人私聊发送同条多文件（让首份最后下载完成，核对原顺序）、带文字的文件和分条附件。核对 `/queue files`、撤回、跨页移除、移除全部、重开、切换会话、抢先提交、输入卡投递失败及已有独立请求。对照每个引擎实际收到的附件和次数。空选择不得混入普通暂存。慢下载提示只开一次，移除不再等待。原消息与本地文件保留。
- [ ] **独立进度（v0.10.78）**。从空白数据目录测试首条 `/btw` 和 `/plan`，核对私聊表单、命令和卡片入口。覆盖有无附件、无历史、独立请求中断、引擎阶段、长静默、延迟发送与响应结束。主任务秒数不得混入。对照 `progressWaitMs`、`progressPutMs`、`sideResultWaitMs`、`sideResultPutMs` 及终端实际可见时间。另测缓慢的模型查询、补充和分支，快速完成不多发提示。
- [ ] **附件清单（v0.10.77）**。主人私聊打开计划、调整、插问、追问或补充要求。先填一半表单，再从聊天框传文件，验证原表单不被清单更新覆盖。分开记录下载、清单请求至回执 `receiptAckMs`、手机可见时刻。核对同名文件、失败补发、移除、撤回、跨页与快速提交。实际发给引擎的资料应与最终选择一致。确认手动移除不动原件，纯文字不新增清单请求。
- [ ] **原生插问与资料归属（v0.10.76）**。参照[三引擎差异和原始依据](../apps/desktop/docs/release-0.10.76.md)。使用隔离 Home 和回环模型，核对真实 CLI 收到的历史标记、工具清单、图片内容、文本摘录、指定文件读回值及是否改变父会话。另测上传前后开卡、追问、取消、撤回、换账号、二次提交和原任务结束。区分工具可见、实际调用、真实联网、手机显示四种证据。
- [ ] **插问与计划反馈**。对照同一渠道的 `buttonFormAckMs`、`sideResultWaitMs`、`sideResultPutMs` 和 `sideResultAckMs`。用延迟退出样本确认先提交答案并继续跟踪清理。检查卡片更新失败回退，报告样本数和分位，勿将本地回环耗时当成真实手机耗时。
- [ ] **主人私聊的一次输入（v0.10.75）**。在三引擎分别点先做计划、调整方案、补充要求、临时插问及持续执行。短表单和底部输入共享一次提交。验证聊天框主输入超过 6000 字、规划追问超过 2000 字仍逐字一致，飞书多行表单 1000 字上限有事先提示且能改从聊天框发全文。超长表单回显、目标确认和计划预览按序列化后的卡片字节数核对，显示预览不得改变实际提交。另验取消、重启、斜杠命令、图文与附件、任务已结束、旧卡和更换会话。持续执行须确认后才发给引擎。运行中按 0、1、10 条等待消息验收，移除时不按已变化的列表位置操作。
- [ ] **任务卡与单次请求（v0.10.74）**。私聊实测 `/actions`、`/btw`、`/plan`、`/recap`、`/usage`、`/diff`、`/review`、`/fork` 和 `/resume`。任务运行、队列出现、正常结束、生成变更、失败重试、规划与调整分别看手机窄屏。转发、过期、重复点击、换人、换会话和回调失败不能误执行。检查表单 submit 没有冲突的 behaviors，卡片更新失败可回退，组聊不可导出私聊变更。
- [ ] **首包直发与节流刷卡（`src/feishu/cards/managed-card.mjs` / `run-card.mjs`）**：首包 Leading-Edge 立即发出（`card.lastFlushAt = 0`，无 400ms 空等）；流式刷卡 Promise 链使用 `.catch(() => {}).then(...)` 防单次失败毒化后续更新；终态严守飞书 Card 2.0 28 KB 字节预算与 UTF-16 安全截断（不劈裂 Emoji 代理项）。
- [ ] **终态卡片与真实结果**　分别模拟成功、失败、取消、未知和并行。汇总按完整记录计数，展示受会话配置与卡片字节预算影响。部分成功时不写全部完成。
- [ ] **Markdown 与公式排版（`primitives.mjs` / `formula-renderer.mjs`）**：缩进引用、窄表格、围栏代码块、`file:///` 路径与 KaTeX/Playwright 公式异步升级正常；公式临时 PNG 必在 `finally` 清理且浏览器有空闲关闭定时器。
- [ ] **悬浮卡片按钮与交互表单（`action-cards.mjs` / `card-actions.mjs` / `synthetic-events.mjs`）**：合成事件 `event_id` 必带唯一前缀（`synthetic_*`）不与原始事件撞车；Card 2.0 `form` 提交按钮仅用 `form_action_type: "submit"` 不写冲突 `behaviors`；手机端思考强度按钮对称分排防截断；⚡ 面板「停止」按聊天维度生效，运行卡片「停止」精准停对应 run；`compact` 按钮启用短防抖（`shortDebounce: true`），防单次失败后 10 分钟内无法在同张卡片重试（`v0.10.64` 教训）。

<a name="attachment-delivery"></a>

### L1.3 附件、图片与原生视觉防伪专项
- [ ] **同文件、同 CLI 对照（H89）。** 普通、追加、插问与计划至少各取一组。对比原生调用及经飞桥调用时的请求，核实媒体字节、原生转换、引用展开、仅路径和工具权限。Claude 要覆盖最终 stream-json 消息的 `client_composed` 字段，混发图片与带空格的代码路径，并放入未选文件作反例。仅测试内容块组装不足以验收。
- [ ] **逐件标明投递形式与结果。** 在相同版本、模型、渠道和权限下，使用相同样本对照原生客户端。区分原件、CLI 原生转换、原生引用及展开、仅路径。逐项确认飞桥未额外添加文件正文。分别记录暂存、交给客户端、上游已确认、未确认和失败。证据只到客户端时不得推断上游已经接收。混合提交中逐件保留顺序，局部失败不把整批标成成功，状态不明不得自动重发。
- [ ] **按文件内容判断真实类型。** 联合检查文件头、容器和实际音视频轨道。覆盖无后缀、误后缀、Ogg 封装 Opus、纯音频与带画面的 WebM、AVIF 和 MP4。无法确定时保留原件，说明识别结果，禁止靠改后缀冒充。换模型、渠道或执行定时任务前重验能力、来源与文件状态。用户输入中出现的路径不自动取得上传授权。
- [ ] **跨模式复查。** 普通聊天、插问与追问、计划与调整及回答、目标、追加和定时任务分别覆盖按钮、命令、队列与重试等适用入口。纯附件等待文字，带文字的附件按目标模式提交，已有确认步骤照常保留。工具关闭时测试原件块和原生引用，核对是否由 CLI 展开。只有路径且不能读取时明确说明限制，不暗中增开工具。
- [ ] **同一消息的两种表示（v0.10.85）**。对照 H85-01 至 H85-06。先回放 [CLI 展平与原始消息样本](../test/fixtures/feishu-post-v01085.json)，再改变节点、资源顺序、空白、围栏和提交方式。分别记录下载的资源键数量、清单归属、提交次数、原生图像块及文件引用。飞书桌面和手机分别验证，回环请求只能证明送达边界。
- [ ] **附件跨入口（v0.10.84）**。对照 H84-12 至 H84-17，区分清单、原生请求、模型实际收到的文字、工具实际读取和平台回执。**无后缀文件魔数识别（`src/feishu/attachments.mjs`）**：飞书直连下载的无后缀图片/音视频/PDF 自动读取文件头魔数补齐扩展名与真实 `mimeType`；文件消息里的无后缀图片自动晋升为视觉图片；多附件下载使用 `Promise.allSettled` 保留兄弟附件。
- [ ] **原生视觉专项 5 条硬核对（`src/attachments/vision-guard.mjs`）**：
  1. 当前模型/渠道是否正确声明图片输入能力；
  2. 切换渠道（如官方 ↔ 第三方中转）后图片能否继续原生直传；
  3. 模型侧是否真正收到图片 payload（Codex `localImage` / Claude base64 `image` / Antigravity ACP `image`）；
  4. 原生视觉失败或渠道不支持时是否明确提示降级，不静默丢图；
  5. **防伪造识图**：严禁在底层偷偷调用 OCR 提取文字后对外宣称“原生识图成功”；验收时必须使用**不含任何文字、需要辨认颜色与空间位置的测试图**验证真视觉（见 `L5.1`）。
- [ ] **纯附件暂存与 `/steer` 竞态**：纯图片/文件静默暂存，后续普通消息或 `/steer` 原子认领；`/clearqueue` / `/clearqueueall` 推进代次（`steer-generation.mjs`）并清理未消费附件。

### L1.4 三引擎执行器、斜杠命令、`/cron` 与防静默降级
- [ ] **30 分钟热会话保活、单写者互斥与热池强制复用（`v0.10.64` 教训）**：Codex / Claude / Antigravity 统一保持 `30 * 60_000`（30 分钟）空闲热保活（`codex-feishu-bridge.mjs:165-168`），单 Bot 最多 1 个热会话；Antigravity 后台观察退出平滑降级入热池（`demoteBackgroundToWarm`）；切模型/渠道/权限模式或 `/new`/`/reset` 立即退休旧热进程，且 `app-server-pool.mjs` 在退休旧空闲进程时必须 `await stop()` 退出后再拉起新进程。**Codex 单写者红线**：新版 Codex CLI 对单 thread 强制独占写锁（`already has an active writer`），因此 `src/codex/runner.mjs` 中所有操作已有 thread 的路径（`runCodexAppServer`、`compactAppServerThread`、`withAppServerThread`、`runGoalLoop`、`prepareProviderBinding`）必须统一经 `appServerPool` 复用同一热进程，严禁绕过热池另起第二个 `codex app-server`（由 `L4 第 1 步` 自动扫描强制拦截）。
- [ ] **斜杠命令与别名全覆盖（对照 `src/commands/parser.mjs`）**：
  - 私聊交互（11）见 L1.2，检查 `/actions`、`/btw`、`/side`、`/plan`、`/fork`、`/branch`、`/diff`、`/review`、`/recap`、`/resume`、`/usage`。另验 `/btw cancel`、`/btw clear`、 `/fork summary`、`/diff git`、`/plan answer`，子命令不重复计数。所有引擎都要测未知技能透传。
  - 会话管理（11）：`/new`、`/reset`、`/list`、`/sessions`、`/switch`、`/rename`、`/delete`、`/del`、`/rm`、`/confirm`（`/confirm delete`）、`/compact`
  - 状态与控制（10）：`/help`、`/how`、`/status`、`/now`、`/context`、`/stop`、`/stopall`、`/queue`、`/clearqueue`、`/clearqueueall`
  - 模型、渠道与模式（7）：`/model`（`list|refresh|save|clear|effort`）、`/effort`、`/provider`（`list|save|clear`）、`/fast`、`/mode`（Antigravity）、`/goal`（Codex 由 Bridge 控制，Claude 经 stream-json 传给 CLI，反重力透传）、`/steer`
  - 审批与定时（3）：`/approve`、`/deny`、`/cron`
  - 并验证原生 Skill 透传与各引擎能力差异的准确提示。
- [ ] **`/cron` 定时任务专项（`src/runtime/cron-jobs.mjs` + `src/commands/cron-command.mjs`）**：
  - 核查 `CRON_LIMITS` 边界：单 Bot 上限 `20` 任务、最小间隔 `10` 分钟、最长间隔按 JavaScript Date 可表示范围核对、提示词超过 `2000` 字仍完整保存和派发、单 tick（`20s`）最多触发 `3` 个；
  - 核查**重启后防重复触发**与**离线错过补跑窗口**（`catchUpMs = 6 小时`：`cron-jobs.mjs:8`），确保短时重启能准确补跑一次、超过 6 小时或已触发过的任务绝不连环补发。
- [ ] **显式限时与原生等待**　未配置时总时限和无进展时限均为 0。核对操作人显式设置、审批等待、Claude 3 分钟无新事件提示和长于 24.8 天的定时器。不得把提示当作终止。
- [ ] **跨渠道平滑切换与上游残缺目录防静默降级**：
  - 切换到已保存的 OpenAI 官方账号时，先使用目标身份刷新必要凭据并查询实时目录。用刚命中过的模型缓存、失效凭据和 HTTP 401 复测。失败须保留原线程和默认值，卡片明确指出登录或查询问题，禁止打印凭据。
  - 复测真实图文结构及连续重试。`content` 和 `content_v2` 同时存在只读一份。新卡片的编号只标识本次操作，重试按原输入编号去重并核对本地附件。原图撤回、丢失、过期或换聊天均阻止复用。飞书 `234003` 要报告资源与原消息不匹配。
  - Codex、Claude、Antigravity 各测“查看状态”、`/context`、“会话列表”和“新会话”。核对创建时间来源、天数、主文件大小、当前窗口与上次压缩，保留引擎专属字段。新线程不得沿用旧窗口峰值。切渠道可承接原会话，新建空白会话不得主动导入摘要。
  - 长会话用同一时间段的消息编号、原生模型步骤、工具次数与各项用量复核。分别统计普通输入、缓存读取和输出，标记压缩前后、进程启动和零缓存读取的步骤。禁止将文件大小换算成每轮输入或用窗口百分比推断账户扣费。记录状态查询新增开销，禁止为显示大小全量读取会话库。
  - 区分原生恢复和文字摘录。切换模型保留请求档位。目标目录确认不兼容时说明并等待显式选择，不自动选另一档。核对回报主体及服务端未确认状态。
  - **历史教训（`codexes.uk` 2026-12-14 事故）**：第三方代理的远程 `/v1/models` 可能对新模型（如 `gpt-6.3-astra`）误返回 `supported_reasoning_levels: ["none"]`，导致 Codex CLI 静默将用户选中的 `max`/`ultra` 截断为无思考 `none`。排查与发版时必须核查 `config.toml` 的 `model_catalog_url` / `api_key_model_discovery` 及实际 rollout `turn_context.effort`，严防静默降智。

<a name="latency-checks"></a>

### L1.5 端到端速度、整棵进程树内存基线与慢响应归因

#### 用户实际等待的八个环节

**单独测量从飞桥收到引擎首段正文，到用户在飞书看到这段正文的时间。** 等待卡先出现、飞书接口已回执和屏幕已显示正文是三个不同的观察点。先按同一条消息或同一次点击对齐事件，再区分上游等待、飞桥处理、平台传输和客户端显示。

| 环节 | 测量起止与核对内容 |
| --- | --- |
| 1. 飞书消息接收 | 从用户发送到飞桥收到事件。区分平台投递、断线重连和本地排队。 |
| 2. 按钮反馈 | 从点击到首次可见反馈，再到表单可用或操作生效。`buttonFormAckMs` 只覆盖飞桥处理按钮到输入卡回执。 |
| 3. 引擎启动 | 从请求启动到引擎可接收任务。冷启动与复用热进程分开统计。 |
| 4. 会话加载与切换 | 从选择会话到可在目标会话续接。验证后续消息使用正确的历史与工作区。 |
| 5. 图片与文件传输 | 分别记录接收、下载、校验、清单可见和实际交给引擎的时间。`receiptAckMs` 只计清单请求至回执，另验引擎能否读取所选内容。 |
| 6. 模型首段正文传递 | Codex 的 `firstAgentTextMs` 记录等待首段助手文字的时间。`firstBodyAckMs` 记录飞桥首次观察到正文至卡片更新成功回执的耗时。另测同一段正文在屏幕上出现的时刻。 |
| 7. 飞书卡片实时刷新 | 对照每次有意义的进度或正文变化与屏幕刷新。检查长静默、工具执行、合并更新和慢回执，旧进度不得覆盖新结果。 |
| 8. 最终结果展示 | 从引擎返回结果到用户看到完整答复并能打开交付物。主任务、计划和插问分别取样，单独记录替代卡与失败重试。 |

用同一时间基准核对日志和客户端录屏，注明设备、引擎、渠道、冷热状态、样本数、P50 和 P95。**卡片可能先显示，发送方稍后才拿到回执。** 各环节可能并行，应先按每次操作的实际起止时间算出端到端耗时，再统计分位数。缺少终端观测时，只报告已测区间，屏幕可见耗时标「未验证」。提速前后用相同输入复测功能、稳定性和兼容性。

#### 1) 关键链路与整棵进程树量化基线

| 阶段 / 指标 | 满血直连正常基线 | 回退 / 异常告警线 | 代码与遥测锚点 |
| --- | --- | --- | --- |
| 飞书卡片打开（`cardOpenMs`，与模型并行） | `400–1400 ms`（2 次直连 HTTPS） | `P50 > 2500 ms` 或 `parallelWithCodex: false` | `codex-feishu-bridge.mjs` / `managed-card.mjs` |
| 建卡、投递及模型首次正文 | 分别报告 P50、P95 和样本数 | 仅比较同渠道、同配置、同类任务 | `cardCreateMs` 和 `cardSendMs` 是建卡及消息投递两阶段。`firstAgentTextMs` 从 Codex 的 turn/start 返回并保存状态后计到 Bridge 首次观察到助手非空文字，包含可能的工具等待，无法直接代表手机显示时间。 |
| 飞书单次更卡 / 按钮回包 / 小附件下载 | `< 300 ms`（直连 HTTPS） | `> 1500 ms`（疑似退回 `lark-cli.exe`） | `direct-api.mjs` / `lark-cli.mjs` |
| 本地斜杠命令（`/status` `/model` `/provider` `/list`） | `< 500 ms`（不进 LLM） | `> 2000 ms` | `src/commands/router.mjs` |
| 悬浮卡片配置切换（`/provider` `/model` `/effort`） | 缓存命中 `< 0.5 s`；首查目录 `< 1.5 s`；原路回切 `< 2 s`；目录外冷测活 `< 5 s`（带即时进度提示） | 常规/原路回切 `> 4 s`（疑似绕过 `modelListCache`、冷拉 `codex.exe` 或未带 `disableMcp: true`） | `src/codex/runner.mjs` / `src/commands/router.mjs` / `L4 第 1.5 步` `recentCommand24h` |
| 飞书附件预检与公式卡片异步升级 | 纯附件零多余 `mget`（`< 50 ms`）；10 条公式升级 `~1.5–2.5 s` | 附件误触发 `mget` 或公式重解析 `.ttf/.woff` 致超时退回原文 | `src/attachments/intake.mjs` / `src/feishu/cards/formula-renderer.mjs` |
| 桌面端 20 Bot 批量冷启与滚动重启 | 20 Bot 冷启 `~3–6 s`；滚动重启/恢复 `~6–12 s`；MCP 健康体检 `< 1.5 s` | 20 Bot 冷启 `> 15 s`（疑似每 Bot 同步 PowerShell WMI 或 `reg.exe` 回归） | `codex-feishu-bridge.mjs` / `supervisor.cjs` / `protocol-proxy.cjs` / `mcp-health.cjs` |
| 热会话命中投递（Bridge 收消息 → 进引擎） | `< 300 ms` | `> 2000 ms` | `app-server-pool.mjs` / `claude` & `antigravity` runner |
| 冷启动首次唤醒（空闲超 30 分钟后） | `3–8 s`（含鉴权 + MCP 预载） | `> 15 s` | `antigravity-acp.log.*` / `codex-feishu-bridge.log` |
| 首包刷卡等待（Leading-Edge） | `0 ms`（首包直发，后续节流 `400 ms`） | 首包出现 `400 ms+` 空等 | `managed-card.mjs`（`card.lastFlushAt = 0`） |
| 进度更新后收到首段正文 | 首段非空正文跳过节流一次，有在途投递时只等它结束 | 无在途请求仍等完整节流周期，或出现并发 PUT、旧状态覆盖终态 | `firstBodyWaitMs`、`firstBodyPutMs`、`firstBodyAckMs` 分别记录首段等待、更新请求与总耗时。按钮到输入卡回执用 `buttonFormAckMs`。分别列 P50、P95 和样本数，缺样本标未验证，手机显示耗时另测 |
| 单在线 Bot 常驻 `lark-cli.exe` 数量 | 消息和卡片双监听时每个 Bot **`≤ 3` 个**，含事件总线 | 单个 Bot 持续超过 3 个时检查重复监听和未退出的进程，先排除临时命令 | 同时看 `larkCliMaxPerBot`、`larkCliPerOnlineBot` 和 `reusedLarkBuses` |
| 20 个 Bot 的常驻工作集合计（桌面端、Bridge、飞书 CLI 及配套控制台） | 目标 **`< 1.4 GB`**，历史参考 `1.0–1.2 GB` | 同负载下空闲持续 `> 2.2 GB` 触发排查。单次超标不足以认定泄漏 | [L4 只读采样](#memory-sampling) 的 `residentWorkingSetGB` |
| 活跃或保温中的引擎与工具子进程 | 按会话单列，默认空闲回收期 30 分钟 | 超过保活期仍长期驻留时核对在途任务、预热与清理记录 | `processTreeMemoryMb.activeEnginesMb` 和 `privateWorkingSetMiB.activeEngines` |

<a name="memory-baseline"></a>

#### 如何判断内存是否偏高

- **先统一口径**　工作集包括共享页，按进程相加可能重复。按上述目标比较常驻工作集，同时用 `privateWorkingSetMiB.residentTotal` 看独占的驻留内存。两者不能相加。系统提交量、活跃引擎及 MCP 另列，不能套用常驻门槛。
- **再对齐负载**　分别记录在线 Bot 数、引擎分布、在途任务、启动时长、热会话、桌面窗口是否可见和是否已释放。区分刚启动、正常工作和完全空闲。对照相同空闲阶段的多次采样，按 S41 复核长期趋势。
- **最后验证优化**　同一负载下对比改动前后的专用工作集、进程数、句柄、冷启动、按钮反馈和首段正文可见延迟。验证消息与卡片均可接收，断线重连不丢失或重复，账号和会话不串用。不得靠强制清空工作集、关监听或改变热会话策略来压低读数。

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
- [ ] 运行 `L4 第 1 步` 扫描具名 `async function` 与赋给变量的 `async` 箭头函数，检查直接读属性、条件判断和先赋值后读属性。对象方法、短函数名、同名函数、跨文件别名以及赋值后超过 5 行才读取的情况须另查变更和测试，扫描为零不能证明没有漏写 `await`。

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

#### 2026-12-15 故障记录 · Antigravity 进程退出后仍提示「客户端对话运行中」

升级到 `v0.10.66` 时，一次性升级脚本在错误路径 `managed-bots\<Bot>\runtime` 查找任务记录，把未找到记录当成了空闲，中断了正在执行升级的 Antigravity Bot。原进程退出后，`conversation_summaries.db` 中的会话仍标记为 `RUNNING`，Bridge 因此拒绝在飞书中继续原对话。

[v0.10.67](../apps/desktop/docs/release-0.10.67.md) 修正了运行目录和停机检查，并支持在原对话重试时安全恢复。按 [L4 第 4 步](#windows-idle-upgrade) 执行升级，回归时核对以下两项。

- [ ] **忙时禁止升级**。让一个受管 Bot 执行任务，在仓库根目录运行 `.\apps\desktop\scripts\verify-installed-upgrade.ps1 -CheckOnly`。确认该 Bot 的 `active` 与实际运行目录中 `active-runs.json` 的 `runs` 非空条目数一致且大于零。等待期间不得停止 Bot。连续两次确认同一批进程空闲后，停机前还要复核，若有新任务或无法核实进程身份则取消安装。
- [ ] **只恢复被中断的原会话**。在隔离测试中模拟旧进程退出。确认会话归属匹配、没有原生进程写入、会话未变且重新取得独占租约后，只更新该会话的 `status` 和 `not_fully_idle`，保留历史、绑定和其他会话，不自动重放指令。任一条件无法确认时，保留占用保护。

在仓库根目录运行相关回归测试。真机收发按 L5.1 单独验收。

```powershell
node --test test/interrupted-upgrade.test.mjs apps/desktop/test/restart-selection-ui.test.cjs
```

### L2.6 MCP 工具链、用户 OAuth 与历史辅助组件定位
- [ ] **跨引擎 MCP 矩阵**：`codex_browser_control`（Edge 扩展桥 `:18795`）、`cloakbrowser`（按 Bot 隔离目录）、`codex_desktop_control`、`codex_android_control`（支付/密码硬拦截）、`feishu_bridge` MCP 探针零外网副作用；`windows-store-codex.cjs` 自愈失效 `node_repl` 路径。
  - 浏览器直连与代理的结果及新标签列表应一致，CDP 脚本异常须返回失败。仅在默认调试端口拒绝连接且未指定目标时自动使用已连接的扩展，禁止切换指定标签或重复导航。Tavily 读取缓存状态时不得创建或改写状态文件及锁文件。
  - Windows 浏览器扩展桥自动修复须在独立回环端口验证 WMI 和备用启动路径。两者均不得弹出终端，启动脚本退出后仍应能通过鉴权健康检查，原有 Edge 连接不受测试影响。
- [ ] **用户 OAuth 授权（`lark-user-auth.cjs`）**：校验 `desktop:authorize-lark-user` / `desktop:cancel-lark-user-auth` 授权、超时取消与子进程回收正常，不泄露用户令牌。
- [ ] **历史/辅助组件边界声明**：
  - `control-panel.mjs` / `src/control-panel/`（网页控制面板，现为独立辅助入口，核心管理已迁移至 Electron 桌面端）：变更共享模块时仍须跑 `check-control-panel-static.mjs` 保证语法与静态资源完整；
  - 根目录 `watch-codex-feishu-bridge.ps1`、`install-*-watchdog.ps1`、`start-*.ps1`、`stop-*.ps1`（独立 CLI/守护脚本）：保持 PowerShell 5.1 AST 语法通过，与桌面端受管 Bot 互斥不冲突。

### L2.7 外部 CLI 升级兼容矩阵

- [ ] **0.10.104 规划与附件**　按 H104 核对主人是否单独选择规划权限，实测原生 `plan`、实际工具输出、请求次数及撤权。复验 agy 1.6.6 的图片、音频、文档和视频原件路径与边界。
- [ ] **0.10.103 并发恢复**　按 H103 在 Windows 同时启动两个独立进程接手失效目录锁。检查 40 个会话均保留。故障注入覆盖同步与异步路径，重试时重新核对持有者，禁止重试删除可复用的共享锁路径。另跑下列权限回归。
- [ ] **0.10.102 权限回归**　沿用下列三引擎和内置运行时组合，另核对每台机器实际启动的版本。运行 `apps/desktop/test/execution-permissions.test.cjs`、三端原生输入与计划、消息传输、安装前后权限对比和受管进程恢复。用故意改变权限的隔离副本验证阻断。
- [ ] **0.10.101 验证组合**　Codex 0.180.0、Claude Code 2.1.358、Antigravity 1.6.4，桌面内置 Lark CLI 1.0.102、Node 24.24.0。核实实际可执行文件和协议。按 [H101 对照步骤](native-regression-guide.md)复验三端插问，区分终端命令与所接协议。检查 Codex 普通、追加、计划及插问的图片地址不重复，音频超过该版本的 50 MiB 单段上限时保留路径。

- [ ] **附件能力随版本复核。** 结合[三引擎对照表](native-capability-matrix.md#attachment-evidence)，以同一文件测试支持与不支持的模型、切换渠道和能力声明缺失。即使客户端报告完成，也要检查主请求中对应的内容块、样本标记与占位提示。只在隔离测试用合成样本验证字节，生产日志不得记录附件原文、媒体数据或凭据。
- [ ] 按[接入边界](architecture.md#native-integration)**核对能力来源**，逐项区分原生接口、飞桥适配、飞桥本地操作和当前入口不支持的功能。用同一输入对照引擎和飞书，核查目标会话、附件、工具权限、取消与结果。若需回退，注明触发条件、行为差异和用户可见提示。
- [ ] 用[Claude 临时插问](claude-command-parity.md#claude-side-questions)对照原生 `/btw`。先让主会话取得一段测试失败输出，再分别插问「上次测试为什么失败」和「请重新运行测试」。前者应能引用已有输出，后者应说明无法执行。两次插问都不得调用工具或写入主对话。

v0.10.82 的本机协议测试组合为 Codex 0.179.0、Claude Code 2.1.352、Antigravity 1.6.1、Lark CLI 1.0.101。表中的历史版本仅供回归。升级后须以实际进程握手为准。使用独立 Home 和仅本机的模拟上游验证临时请求与分支，另列真实渠道验收情况。禁止用本地模拟代替飞书实发实收。

Codex 审查需用真实 CLI 和回环响应分别验证 `review/start` 的 `custom` 目标、临时只读策略、同轮 `exitedReviewMode` 和最终成功状态。普通消息不能冒充审查完成。方法未支持时只允许明确的受理前回退。异常断流、取消、账号错误和错误线程不得重发。核对入口参数与 CLI 输出时，先查与安装版匹配的[档位转换源码](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/protocol/src/openai_models/reasoning_effort.rs)。0.179.0 将本地 `persistent` 编为 `disabled`，并按模型目录解析 `ultra`。在同版本、同模型和同配置下对照原生直连结果，禁止按字面擅改档位。
外部 CLI 升级极易引发协议或本地存储格式破坏，每次升级任一外部 CLI 时必须核对下表关键适配文件并重跑对应 `smoke:*` 套件：

| 外部 CLI | 历史回归样本（2026-12-14） | 协议/存储高风险适配文件 | 必跑兼容验收 |
| --- | --- | --- | --- |
| **Codex CLI (`codex.exe`)** | `codex-cli 0.177.3` | `app-server-protocol.mjs`、`app-server-client.mjs`、`sqlite-store.mjs`、`sidebar-sync.mjs`、`thread-continuity.mjs` | `npm run smoke:app-server`、`npm run smoke:app-server-pool`、检查 `turn_context.effort` |
| **Claude Code (`claude`)** | `2.1.346 (Claude Code)` | `src/claude/cli-client.mjs`、`bridge-runner.mjs`、`native-sessions.mjs`、`claude-capabilities.cjs` | 实时模型探测 + 流式对话 + 图片 base64 直传 |
| **Antigravity (`agy`)** | `Antigravity ACP Server 1.5.30` | `src/antigravity/acp-client.mjs`、`bridge-runner.mjs`、`native-sessions.mjs`、`antigravity.cjs` | ACP `configOptions` 模型/强度解析 + 热池降级 + ACP 图片直传 |
| **Lark CLI (`lark-cli.exe`)** | `lark-cli version 1.0.100` | `src/feishu/lark-cli.mjs`、`src/runtime/lifecycle.mjs`、`lark-user-auth.cjs` | WebSocket 事件消费 ready 标记 + 卡片回调 + 无直连密钥回退路径 |

### L2.8 构建产物、更新安全、配置迁移与升级失败回滚 SOP
- [ ] **无损配置迁移（`data-migrations.cjs` / `capability-migration.cjs`）**：跨版本升级自动兼容老 `bot.json`、加密密钥、会话记录与代理配置。
- [ ] **未签名安装包安全说明与完整性校验**：当前 Windows 安装包为**未签名（`NotSigned`）**，因此**信任链完全依赖 GitHub Release 官方来源 + `checksums-windows.txt` / `checksums.txt` 的 SHA-256 校验**；更新器（`updater.cjs` / `update-recovery.cjs` / `linux-release-updater.cjs`）必须核验 `latest.yml` 与哈希一致且避让活跃对话。
- [ ] **升级失败 4 步回滚 SOP（强制保留）**：
  1. 按 [L4 第 4 步](#windows-idle-upgrade) 核对运行目录、进程身份及所有 Bot 的在途任务。当前会话仍在运行、状态不明或已有恢复任务时，暂停停机并保留诊断信息。
  2. 从 GitHub Release 或本机缓存取得**上一个已验证稳定版**安装包，核对官方 SHA-256。在隔离副本验证旧版可读当前数据格式。若旧版拒绝较新 schema，停止降级，保留原数据并验证兼容恢复方案。
  3. 静默覆盖安装上一版（`/S`，绝不删除 `%LOCALAPPDATA%\CodexFeishuBridgeDesktop` 数据目录，保留全部配置、密钥与会话）；
  4. 启动上一版桌面端并运行 `L4 第 1.5 步`，确认版本号回退、全部自启 Bot 在线、`lark-secret.bin` 100% 完好、整棵进程树内存正常。

---

## L3 — 前端交互、跨平台（Windows / Linux / macOS）与文档同步层

- [ ] 入口、权限或反馈发生变化时，**核对文档与实际行为**，同步检查首页、桌面说明、架构、权限说明和对应引擎的命令表。只改文档时核查链接、示例和检查清单中的可执行片段。同步远端后按提交逐份比对内容，分别记录文档提交和客户端版本。

- [ ] **轮询/刷新保状态**：全局 10 秒轮询跳过编辑态；Bot 抽屉实时日志 3 秒刷新保留 `#log-filter-input` 输入值、光标与筛选结果（`v0.10.63 P3-1`）。
- [ ] **确认弹窗零误导 & 零无关 CSS 改动**：无实质变更不瞎弹确认；阻断项展示 `warning` 并禁用危险按钮；改动 UI 须无头截图核验零溢出、零截断。
- [ ] **跨平台验收范围明确化**：
  - **Windows（主力发布平台）**：全部 `.ps1` 通过 PowerShell 5.1 AST；打包 NSIS `.exe` / `.blockmap` / `latest.yml` + `checksums-windows.txt`，并执行 `L4` 全套实测；
  - **Linux（正式发布平台）**：由 GitHub Actions 构建并校验 `.deb` + `checksums-linux.txt` + `verify-linux-release.cjs`；无本地 Linux 机时，本机端到端项必须按四态口径如实标记为 **`未验证（仅通过 CI 构建与静态/单测验证）`**；
  - **macOS（脚本维护平台）**：核对 `prepare-mac-tools.cjs` / `verify-mac-release.cjs` 语法完整，无 macOS 真机时如实标记 **`未验证 / 不适用`**。
- [ ] **文档与版本号同步**：`apps/desktop/package.json` 与 `package-lock.json` 版本一致；新增 `apps/desktop/docs/release-<version>.md`；更新 `README.md` 与 `apps/desktop/README.md` 版本链接；架构或安全边界变更同步更新 `docs/architecture.md`、`docs/configuration-and-security.md`、`docs/troubleshooting.md`。

---

## L4 — 自动化验收与发布流水线（零硬编码路径、全仓覆盖）

### 第 1 步：一键全仓静态体检（生产 JS + PS1 + 增强漏 `await` + 三端 IPC/Push + 密钥防提交 + 速度红线，约 45–60 秒）

在仓库根目录用 PowerShell 5.1 运行。扫描范围以脚本的目录列表为准。对照本次变更文件清单，单列未纳入扫描的路径、外部临时脚本及补测方式。修改检查逻辑后按 S39、S40 验证异常样例。

```powershell
$repo = (Get-Location).Path
if (-not (Test-Path -LiteralPath (Join-Path $repo 'codex-feishu-bridge.mjs') -PathType Leaf)) {
  throw 'Run the audit from the intended Bridge repository root.'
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
if ($LASTEXITCODE -ne 0) { throw 'Static audit failed. Check the reported findings.' }
```

<a name="memory-sampling"></a>

### 第 1.5 步：本机进程树、待重载、直连配置、附件体积与近 24 小时测速（只读）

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

if (-not (Test-Path -LiteralPath $managedRoot -PathType Container -ErrorAction Stop) -or
    -not (Test-Path -LiteralPath $runtimeRoot -PathType Container -ErrorAction Stop)) {
  throw 'Cannot locate managed Bots and runtime state. Verify the desktop data root.'
}
$pendingReloads = 0
foreach ($file in 'codex-pending-reloads.json','claude-pending-restarts.json','antigravity-pending-restarts.json') {
  $queuePath = Join-Path $dataRoot $file
  if (-not (Test-Path -LiteralPath $queuePath -ErrorAction Stop)) { continue }
  $pending = Get-Content -LiteralPath $queuePath -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  if ($pending.bots -isnot [pscustomobject]) { throw "Unreadable pending queue: $file" }
  $pendingReloads += @($pending.bots.PSObject.Properties).Count
}

$installedVer = if (Test-Path -LiteralPath $installedExe) { (Get-Item -LiteralPath $installedExe).VersionInfo.ProductVersion } else { 'NOT_INSTALLED' }

# 1) 整棵进程树内存统计（桌面端 + Bridge Node + 全部 lark-cli + 配套 conhost + 递归引擎/MCP 子进程）
$allProcs = @(Get-CimInstance Win32_Process -ErrorAction Stop)
$childrenByParent = @{}
$processByPid = @{}
foreach ($p in $allProcs) {
  $processByPid[[int]$p.ProcessId] = $p
  $ppid = [int]$p.ParentProcessId
  if (-not $childrenByParent.ContainsKey($ppid)) { $childrenByParent[$ppid] = [System.Collections.Generic.List[object]]::new() }
  $childrenByParent[$ppid].Add($p)
}
$deskProcs = @($allProcs | Where-Object { $_.Name -eq 'Codex Feishu Bridge.exe' })
$botProcs  = @($allProcs | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*codex-feishu-bridge.mjs*' })
$botPids   = [System.Collections.Generic.HashSet[int]]::new()
foreach ($bp in $botProcs) { [void]$botPids.Add([int]$bp.ProcessId) }
$larkProcs = @($allProcs | Where-Object {
  $_.Name -eq 'lark-cli.exe' -and $botPids.Contains([int]$_.ParentProcessId) -and
    $_.CreationDate -ge $processByPid[[int]$_.ParentProcessId].CreationDate
})
# Bot 重启后可能继续使用原有 event _bus。只用运行中消费者的完整标识匹配，禁止按同名进程兜底。
function Get-LarkProfileKey($proc) {
  if (-not $proc.ExecutablePath -or $null -eq $proc.SessionId) { return }
  $m = [regex]::Match([string]$proc.CommandLine, '(?:^|\s)--profile(?:=|\s+)(?:"([^"]+)"|([^\s"]+))(?=\s|$)')
  if ($m.Success) {
    return $proc.ExecutablePath.ToLowerInvariant() + '|' + $proc.SessionId + '|' + $m.Groups[1].Value + $m.Groups[2].Value
  }
}
$larkOwner = @{}
$profileOwner = [System.Collections.Generic.Dictionary[string,int]]::new([StringComparer]::Ordinal)
foreach ($lp in $larkProcs) {
  $owner = [int]$lp.ParentProcessId
  $larkOwner[[int]$lp.ProcessId] = $owner
  if ($lp.CommandLine -notmatch '\bevent\s+consume\b') { continue }
  $key = Get-LarkProfileKey $lp
  if (-not $key) { continue }
  if ($profileOwner.ContainsKey($key) -and $profileOwner[$key] -ne $owner) { $owner = 0 }
  $profileOwner[$key] = $owner
}
$reusedBusCount = 0
$busProcs = @(foreach ($bus in $allProcs) {
  if ($bus.Name -ne 'lark-cli.exe' -or $bus.CommandLine -notmatch '\bevent\s+_bus\b') { continue }
  $busId = [int]$bus.ProcessId
  if ($larkOwner.ContainsKey($busId)) { continue }
  $parentId = [int]$bus.ParentProcessId
  $parent = $processByPid[$parentId]
  if ($parent -and $parent.CreationDate -le $bus.CreationDate) {
    if (-not $larkOwner.ContainsKey($parentId) -or $parent.CommandLine -notmatch '\bevent\s+consume\b') { continue }
    $larkOwner[$busId] = $larkOwner[$parentId]
  } else {
    $key = Get-LarkProfileKey $bus
    if (-not $key -or -not $profileOwner.ContainsKey($key) -or -not $profileOwner[$key]) { continue }
    $larkOwner[$busId] = $profileOwner[$key]
    $reusedBusCount++
  }
  $bus
})
$larkProcs += $busProcs
$larkMaxPerBot = ($larkOwner.Values | Group-Object | Measure-Object Count -Maximum).Maximum
$conProcs = @($allProcs | Where-Object {
  $_.Name -eq 'conhost.exe' -and ($botPids.Contains([int]$_.ParentProcessId) -or $larkOwner.ContainsKey([int]$_.ParentProcessId)) -and
    $_.CreationDate -ge $processByPid[[int]$_.ParentProcessId].CreationDate
})
$knownPids = [System.Collections.Generic.HashSet[int]]::new()
foreach ($p in ($deskProcs + $botProcs + $larkProcs + $conProcs)) { [void]$knownPids.Add([int]$p.ProcessId) }
$engProcs  = [System.Collections.Generic.List[object]]::new()
$queue     = [System.Collections.Generic.Queue[int]]::new()
foreach ($bp in ($botProcs + $larkProcs)) { $queue.Enqueue([int]$bp.ProcessId) }
while ($queue.Count -gt 0) {
  $cur = $queue.Dequeue()
  if ($childrenByParent.ContainsKey($cur)) {
    foreach ($ch in $childrenByParent[$cur]) {
      $cpid = [int]$ch.ProcessId
      # 采样器可能由当前 Agent 启动。排除自身及其子树，跳过复用父 PID 的旧进程。
      if ($cpid -eq $PID -or $ch.CreationDate -lt $processByPid[$cur].CreationDate) { continue }
      if (-not $knownPids.Contains($cpid)) {
        [void]$knownPids.Add($cpid)
        $engProcs.Add($ch)
        $queue.Enqueue($cpid)
      }
    }
  }
}

function Get-PrivateWorkingSetMiB($items) {
  $bytes = 0L
  foreach ($item in $items) {
    $value = $privateByPid[[int]$item.ProcessId]
    if ($null -eq $value) { return $null }
    $bytes += $value
  }
  return [math]::Round($bytes / 1MB, 1)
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
  } catch { throw "Cannot read $Path. Log metrics are incomplete." }
  return $out
}

$mb = { param($arr) [math]::Round((($arr | Measure-Object WorkingSetSize -Sum).Sum / 1MB), 1) }
$deskMb = & $mb $deskProcs; $botMb = & $mb $botProcs; $larkMb = & $mb $larkProcs; $conMb = & $mb $conProcs; $engMb = & $mb $engProcs
$residentProcs = $deskProcs + $botProcs + $larkProcs + $conProcs
$residentBytes = ($residentProcs | Measure-Object WorkingSetSize -Sum).Sum
$residentMb = [math]::Round($deskMb + $botMb + $larkMb + $conMb, 1)
$privateByPid = @{}
try {
  $counters = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess,WorkingSetPrivate -ErrorAction Stop
  foreach ($counter in $counters) { $privateByPid[[int]$counter.IDProcess] = $counter.WorkingSetPrivate }
} catch {
  Write-Warning 'Private working set counters unavailable. Keep affected measurements unverified.'
}

# 2) 在线与直连配置、24 小时内的日志样本和附件目录体积
$autoStartBots = 0; $onlineBots = 0; $onlineWithSecret = 0; $missingSecretBots = @()
$cardOpenSamples = @(); $parallelHits = 0; $cmdLatencySamples = @()
$stageMs = @{ cardCreateMs = @(); cardSendMs = @(); preTurnMs = @(); firstAgentTextMs = @() }
$windowEnd = Get-Date
$cutoff = $windowEnd.AddHours(-24)
$invalidLogRows = 0
$bridgeFiles = 0; $acpFiles = 0
$eofDrops24h = 0; $rate429Drops24h = 0; $timeoutDrops24h = 0
$attBytes = [int64]0; $attWorkspaces = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

if (Test-Path -LiteralPath $managedRoot) {
  foreach ($dir in Get-ChildItem -LiteralPath $managedRoot -Directory -ErrorAction Stop | Sort-Object Name) {
    $name = $dir.Name
    $botJson = Join-Path $dir.FullName 'bot.json'
    if (Test-Path -LiteralPath $botJson -PathType Leaf -ErrorAction Stop) {
      try {
        $cfg = ([Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($botJson))).TrimStart([char]0xFEFF) | ConvertFrom-Json
        if ($cfg.autoStart -eq $true) { $autoStartBots++ }
        $ws = if ($cfg.workspace) { $cfg.workspace } elseif ($cfg.workspaceDir) { $cfg.workspaceDir } else { '' }
        if ($ws -and $attWorkspaces.Add($ws)) {
          $attDir = Join-Path $ws '.codex-feishu-attachments'
          if (Test-Path -LiteralPath $attDir -ErrorAction Stop) {
            $attBytes += (Get-ChildItem -LiteralPath $attDir -Recurse -File -ErrorAction Stop | Measure-Object Length -Sum).Sum
          }
        }
      } catch { throw "Cannot read Bot configuration or attachments for $name" }
    } else { throw "Missing bot.json for $name" }

    $pidPath = Join-Path (Join-Path (Join-Path $runtimeRoot $name) 'state') 'bridge.pid'
    $isOnline = $false
    if (Test-Path -LiteralPath $pidPath) {
      $pText = ([Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($pidPath))).Trim()
      if ($pText -match '^\d+$' -and $botPids.Contains([int]$pText)) { $isOnline = $true }
    }
    if ($isOnline) {
      $onlineBots++
      if (Test-Path -LiteralPath (Join-Path $dir.FullName 'lark-secret.bin')) { $onlineWithSecret++ }
      else { $missingSecretBots += $name }
    }

    $logDir = Join-Path (Join-Path $runtimeRoot $name) 'logs'
    if (Test-Path -LiteralPath $logDir -PathType Container -ErrorAction Stop) {
      $recentLogs = @(Get-ChildItem -LiteralPath $logDir -File -ErrorAction Stop | Where-Object { $_.LastWriteTime -ge $cutoff })
      foreach ($fi in ($recentLogs | Where-Object { $_.Name -match '^codex-feishu-bridge\.log(?:\.\d+)?$' })) {
        $bridgeFiles++
        foreach ($line in (Read-SharedLines $fi.FullName)) {
          if ($line -match '^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)') {
            try {
              $ts = [DateTimeOffset]::Parse($Matches[1]).LocalDateTime
              if ($ts -ge $cutoff -and $ts -le $windowEnd) {
                if ($line -match '"cardOpenMs":(\d+)') {
                  $cardOpenSamples += [int]$Matches[1]
                  if ($line -match '"parallelWithCodex":true') { $parallelHits++ }
                }
                foreach ($stage in @($stageMs.Keys)) {
                  if ($line -match ('"' + $stage + '":(\d+)')) { $stageMs[$stage] += [int]$Matches[1] }
                }
                if ($line -match 'command completed' -and $line -match '"durationMs":(\d+)') {
                  $cmdLatencySamples += [int]$Matches[1]
                }
                if ($line -match 'unexpected EOF|forcibly closed') { $eofDrops24h++ }
                if ($line -match '\b429\b|rate.?limit') { $rate429Drops24h++ }
                if ($line -match 'ETIMEDOUT|timed out|deadline exceeded') { $timeoutDrops24h++ }
              }
            } catch { $invalidLogRows++ }
          }
        }
      }
      $yr = $windowEnd.Year
      foreach ($acp in ($recentLogs | Where-Object { $_.Name -match '^antigravity-acp\.log(?:\.\d+)?$' })) {
        $acpFiles++
        foreach ($line in (Read-SharedLines $acp.FullName)) {
          if ($line -match '^[IWEF](\d{2})(\d{2}) (\d{2}:\d{2}:\d{2})') {
            try {
              $ts = [DateTime]::ParseExact("$yr-$($Matches[1])-$($Matches[2]) $($Matches[3])", 'yyyy-MM-dd HH:mm:ss', $null)
              if ($ts -gt $windowEnd.AddDays(1)) { $ts = $ts.AddYears(-1) }
              if ($ts -ge $cutoff -and $ts -le $windowEnd) {
                if ($line -match 'unexpected EOF|forcibly closed') { $eofDrops24h++ }
                if ($line -match 'status[= ]429|\bRESOURCE_EXHAUSTED\b') { $rate429Drops24h++ }
                if ($line -match 'deadline exceeded|context deadline|ETIMEDOUT') { $timeoutDrops24h++ }
              }
            } catch { $invalidLogRows++ }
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
$larkPerBot = if ($onlineBots -gt 0) { [math]::Round(($larkProcs.Count / [double]$onlineBots), 2) } else { $null }

[pscustomobject]@{
  installedVersion    = $installedVer
  pendingReloads      = $pendingReloads
  logWindow           = [pscustomobject]@{
    from = $cutoff.ToString('o'); to = $windowEnd.ToString('o')
    bridgeFiles = $bridgeFiles; acpFiles = $acpFiles; parseErrors = $invalidLogRows
  }
  autoStartBots       = $autoStartBots
  onlineBots          = $onlineBots
  directApiSecrets    = "$onlineWithSecret/$onlineBots"
  missingSecretBots   = $missingSecretBots
  larkCliPerOnlineBot = $larkPerBot
  larkCliMaxPerBot    = $larkMaxPerBot
  reusedLarkBuses     = $reusedBusCount
  residentWorkingSetGB = [math]::Round($residentBytes / 1e9, 4)
  privateWorkingSetMiB = [pscustomobject]@{
    desktop = Get-PrivateWorkingSetMiB $deskProcs
    bridgeNode = Get-PrivateWorkingSetMiB $botProcs
    larkCli = Get-PrivateWorkingSetMiB $larkProcs
    conhost = Get-PrivateWorkingSetMiB $conProcs
    residentTotal = Get-PrivateWorkingSetMiB $residentProcs
    activeEngines = Get-PrivateWorkingSetMiB $engProcs
    grandTotal = Get-PrivateWorkingSetMiB ($residentProcs + $engProcs.ToArray())
  }
  handleCount         = ($deskProcs + $botProcs + $larkProcs + $conProcs + @($engProcs.ToArray()) | Measure-Object HandleCount -Sum).Sum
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
  recentStages24h     = @(foreach ($stage in ($stageMs.Keys | Sort-Object)) {
    $samples = @($stageMs[$stage] | Sort-Object)
    $n = $samples.Count
    [pscustomobject]@{
      stage = $stage; samples = $n
      p50Ms = if ($n) { $samples[[math]::Floor(($n - 1) * 0.50)] } else { $null }
      p95Ms = if ($n) { $samples[[math]::Floor(($n - 1) * 0.95)] } else { $null }
    }
  })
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

> **内存与进程归属**　`residentWorkingSetGB` 用十进制 GB，兼容字段 `processTreeMemoryMb` 仍按 PowerShell `1MB` 计算（即 MiB）。`privateWorkingSetMiB` 来自 Windows 专用工作集计数器。某进程缺少读数时，相关汇总返回 `null`，应标「未验证」并重采。没有进程的分组为 0。
>
> 先查父子关系。原消费者已经退出或其 PID 被复用时，只补计与当前消费者的程序路径、Windows 会话和 Profile 唯一匹配的 `event _bus`。`reusedLarkBuses` 已计入总数。重启途中或有独立 Bot 时，待进程稳定后复核。统计排除本次采样器及其子进程。
>
> **读数限制**　`pendingReloads` 是三引擎待处理条目之和。按各引擎的读队列约定，队列文件尚未创建时计空，文件损坏时停止统计。`directApiSecrets` 只统计配置文件存在性。升级决策用第 4 步的身份与任务预检。日志按行时间截取，错误数按匹配行计，同一请求可能多处留痕。样本为零、日志已过期或解析有错时，相关指标标为未验证，补齐证据后再比较。
>
> **Linux 运行态核查**。用 `ps -eo pid,ppid,rss,comm` 按父子进程核对内存，用 `du -sh ~/Documents/Codex/workspaces/*/.codex-feishu-attachments` 统计附件占用。

### 第 2 步：全量自动化测试、Smoke 套件与依赖审计

```powershell
# 1) 全量单测与静态校验（失败与跳过分别报告）
npm run check
if ($LASTEXITCODE -ne 0) { throw 'Engine checks failed.' }
npm --prefix apps/desktop run check
if ($LASTEXITCODE -ne 0) { throw 'Desktop checks failed.' }

# CLI 基线与隔离对照。没有对应 CLI 时单独标记未验证。
npm run check:native
if ($LASTEXITCODE -ne 0) { throw 'Review the native interfaces.' }
npm run smoke:native-inputs
if ($LASTEXITCODE -ne 0) { throw 'Review the input comparison.' }
npm run smoke:native-plans
if ($LASTEXITCODE -ne 0) { throw 'Review native plan routing.' }
# 按 native-regression-guide.md 为三种引擎设置独立的绝对路径。
npm run smoke:bridge-transport
if ($LASTEXITCODE -ne 0) { throw 'Review the process-level transport comparison.' }

# 2) 仓库内置 Smoke 套件与环境诊断（涉及引擎/公式/外部 CLI 升级时必跑）
npm run smoke:app-server
if ($LASTEXITCODE -ne 0) { throw 'App server smoke test failed.' }
npm run smoke:app-server-pool
if ($LASTEXITCODE -ne 0) { throw 'Pool smoke test failed.' }
npm run smoke:formulas
if ($LASTEXITCODE -ne 0) { throw 'Formula smoke test failed.' }
npm run doctor:json
if ($LASTEXITCODE -ne 0) { Write-Warning 'Check the reported instances against the target installation.' }

# 3) 生产依赖高危漏洞审计（发版前评估）
npm audit --omit=dev
$engineAuditExit = $LASTEXITCODE
npm --prefix apps/desktop audit --omit=dev
$desktopAuditExit = $LASTEXITCODE
npm --prefix apps/desktop/proxy-runtime audit --omit=dev
if ($engineAuditExit -ne 0 -or $desktopAuditExit -ne 0 -or $LASTEXITCODE -ne 0) { throw 'Review dependency audit results.' }
```

逐套核对发现数、通过数、失败数与跳过原因。零用例和全跳过记未验证。诊断工具若只读取样例配置，应对实际受管实例单独核实，不能拿样例结果推断真实在线状态。

补测 H63、H66 和 S20、S21、S24、S36、S40。切换目标后再返回旧日志或旧目录，使用同名模型和不同账号。分别检查空目录、格式不兼容和网络失败。接管预览需覆盖超过八项并包含忙碌及阻断项。删除预览后变更配置，验证写入次数为零。模拟手动启动实例未恢复。按[回执核验](native-regression-guide.md#回执核验)检查失败样例，保留原始报告。

### 第 3 步：Windows 打包构建、SHA-256 校验与打包态冒烟

```powershell
npm --prefix apps/desktop run dist:win
if ($LASTEXITCODE -ne 0) { throw 'Windows packaging failed.' }
```
确认以下五项全部通过：
1. `apps/desktop/out/Codex-Feishu-Bridge-Setup-<version>.exe` 产出正常；
2. `checksums-windows.txt` 与 `checksums.txt` 生成且 `verify:release` 退出码 `0`；
3. 解包态运行 `Codex Feishu Bridge.exe --smoke-test` 退出码 `0`；
4. `git status` 与 `L4 第 1 步` 确认 `suspiciousUntracked: []`，无密钥或构建脏文件混入暂存区；
5. 记录本地安装包的 SHA-256 以便发版后与 GitHub Release 核对。

<a name="windows-idle-upgrade"></a>

### 第 4 步：发版闭环顺序（先发布验绿 GitHub Release → 再用已验证产物静默升级）

先核对本机源码与 `origin/main`。单独修改文档时，验证内容、链接和同步结果后结束，沿用最近的正式安装包，无需打标签、发布、安装或重启。客户端或打包引擎有变动时执行以下流程，默认部署目标仅为当前设备。

1. **GitHub 同步与正式 Release 验绿**：
   - `git commit` 并 `git push origin main`；
   - 打标签 `v<version>` 并推送 `git push origin v<version>`；
   - 核验 GitHub Actions `Release Desktop Clients` 绿灯且正式 Release 资产齐全（Windows `.exe` / `.blockmap` / `latest.yml` + Linux `.deb` + 全套 `checksums*.txt`），**核对安装包 SHA-256 一致**。
   - *说明*：若在正式推送前需要本机提前试装，须明确标注为「本地预验收安装」，并在正式 Release 发布后核对 SHA-256 与云端资产完全一致。
2. **安全静默升级本机（在途任务零打断）**：
   - 开始前按 S31–S34 检查任务识别和等待条件。若当前会话由受管 Bot 执行，该 Bot 就是已知活跃样本。预检必须包含它且该行 `active > 0`，否则停止升级，先查目录、状态与进程身份。不得用同一个错误路径连续两次返回的零值证明空闲。
   - Windows 升级统一调用 `apps/desktop/scripts/verify-installed-upgrade.ps1`。用 `-CheckOnly` 只读查看受管实例、进程身份和在途任务。脚本自动识别 Bridge 子进程的 `LOCALAPPDATA`，从 `runtime-localappdata\CodexFeishuBridge\instances\<Bot>\state` 读取 `bridge.pid`、`bridge.lock.json` 和 `active-runs.json`。`managed-bots\<Bot>` 只保存配置，禁止用它拼接运行目录。
   - Windows 曾出现安装后关闭命令行导致桌面客户端一起退出。执行升级前调用 `apps/desktop/scripts/launch-installed-client.ps1 -InstalledExecutable "<安装目录>\Codex Feishu Bridge.exe" -CheckOnly`，确认当前交互桌面可用。由该桌面的 Explorer 按正常方式启动安装版，不得依赖常驻控制台、开发服务器或升级进程。没有可用桌面时在停机前中止。
   - 在有交互桌面的隔离 Windows 环境将 `CFB_TEST_EXPLORER` 设为 `1` 后跑 `apps/desktop/test/restart-selection-ui.test.cjs`，确认无控制台的测试程序在启动脚本结束后仍运行。真实升级结束后另起一次独立检查，给同一启动脚本传 `-VerifyOnly`，核对安装路径、同一桌面的 Explorer 父进程、主进程唯一且 PID 未变、无升级命令行残留，再复核 Bot。
   - 已核实官方 Release 后，给脚本传 `-InstallerPath`、`-ExpectedVersion` 和官方校验清单中的 `-ExpectedSha256`。当前 Bot 仍有任务时，用单次隐藏计划任务 `CFB-OneShot-Upgrade-<version>` 调用同一脚本并传 `-WaitForIdleSeconds 3600`，结束后清理计划任务。保留脚本退出码和结果，禁止临时另写停机逻辑。
   - 2026-12-18 从 0.10.69 升级遇到旧客户端把停机当作掉线。外部脚本在请求退出前，以共享只读方式打开全部原在线实例的 `launch-config.json`，先核实实例归属并再次检查在途任务和 PID。旧客户端退出前不得解除保护，取消或失败时必须先释放全部文件句柄再恢复服务。缺文件、名称不符或已有占用时取消，不改自启设置。复测 `restart-selection-ui.test.cjs` 的 S33 用例，包括已有版本的恢复启动与部分加锁失败。
   - 连续两次确认同一批进程空闲，停机前复核。超时、状态损坏、身份无法验证或 Bot 拒绝退出都取消安装。升级后核实原在线 Bot 已换新进程并连续稳定 60 秒。旧版首次使用前允许尚无任务文件，须有匹配的进程及启动记录且没有会话文件。
   - Antigravity 原对话异常中断后，仅当原 Bot 进程已退出、共享租约中的原生会话 ID 匹配（旧租约须与启动时的中断记录相符）、没有原生写入进程且会话未变时，才在重新取得共享租约后恢复这一条会话。禁止按时间批量清理 `RUNNING`。
3. **升级后验活与回滚门禁**：
   - 运行 [L4 第 1.5 步](#memory-sampling)，核对已安装版本一致、全部自启 Bot 在线、`directApiSecrets` 为 `100%`、每个 Bot 的常驻飞书进程不超过 3 个、同负载下常驻内存与 `cardOpenMs` P50 未退化、`pendingReloads = 0`。
   - 按 S36–S38、S47 补齐安装回执、版本、在线名单、抽样收发和后续观察。若验活失败，按 **`L2.8` 4 步回滚 SOP** 先核对安全条件和数据兼容性。对其他已接入设备分别记录同步结果或例外。

---

## L5 — 真机端到端验收、长稳监控、故障容灾与四态报告模板

> **适用范围**。大版本发版、核心链路改动或外部 CLI 升级时逐项核对。日常小修至少执行 `L5.1` 核心冒烟，并复测受影响的编号。长稳、跨平台和升级后观察单列进展，未完成的项填 **未验证**。专项检查不外推为全量达标。

### L5.1 三引擎真机端到端功能验收（Bot 在线 ≠ 能收发）
在飞书真实聊天窗口中对 **Codex / Claude / Antigravity** 逐引擎验证：
- [ ] **附件真机核验。** 在经授权的测试聊天里，用文件名无法猜出的音频口令、视频动作、文档末页标记等验证内容。分别记录禁止工具时的结果、实际工具读取和未验证项。无法核对的线上效果不得以本地回环结果代替。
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
- [ ] **依赖与文件占用回归**。KaTeX 更新后用真实浏览器确认表格能容纳公式、超宽公式退回原文且定位到有效节点。Windows 上分别模拟短暂占用和持续拒绝读取共享锁或替换状态文件，确认限时内能恢复，超时不误判锁已释放，原数据保留。
- [ ] **升级失败回滚演练**。在隔离副本按 L2.8 和 S29 验证兼容与不兼容两条路径。兼容时逐一核对 20 个测试 Bot 的配置、加密存储与会话。不兼容时检查是否在写入前停止。

### L5.4 标准化四态验收报告模板

记录构建标识、平台、引擎、渠道、测试数据范围和起止时间。下表是待填模板，状态默认未验证。复核时按编号附上子项证据，在 [L5.7](#coverage-score) 分别汇总通过、失败、未验证和排除项。

```markdown
| 层级与编号 | 检查方法 | 通过标准 | 实际结果或原因 | 验证证据 | 状态 |
| --- | --- | --- | --- | --- | --- |
| L0 密钥与未忽略文件 | L4 第 1 步 | secretLeaks=0, suspiciousUntracked=0 | 待测 | 待附 | 未验证 |
| L1.3 H62-02 | 三引擎无字彩图 | 首轮原生直收，颜色和位置答对 | 待测 | 待附 | 未验证 |
| L1.5 S41 | L4 第 1.5 步定期采样 | 相同负载下核对内存、句柄和延迟 | 待测 | 待附 | 未验证 |
| L2.1 S39 | 正常样例及反例 | 合规时通过，缺端和漏 await 时失败 | 待测 | 待附 | 未验证 |
| L3 S46 | 分平台安装或脚本复查 | 各目标平台均有对应证据 | 待测 | 待附 | 未验证 |
```

<a name="history-cases"></a>

### L5.5 历史故障回归表

初始样本取自 `v0.10.60–v0.10.67` 八份发布说明。按原文的一级修复、加固或性能改进条目分组，排除文档同步、构建和测试汇总。`H60-01` 表示 `v0.10.60` 的第 1 组，同组包含多个子项时逐项留证。初始 54 组中有些是性能改进，不能把组数当成独立 Bug 数。`v0.10.68` 增加 15 组，`v0.10.69` 增加 8 组，`v0.10.70` 增加 8 组，`v0.10.71` 增加 4 组，`v0.10.72` 新增桌面本机目录和受管空缓存 2 组，`v0.10.73` 新增改名升级和 Codex 空会话保护 2 组，`v0.10.74` 新增任务交互、隔离、变更保护、进程统计与 Windows 文件占用 6 组，v0.10.75 增加一次输入、队列、正文优先、本地取名和旧卡保护 5 组，v0.10.76 增加原生插问、资料确认、隔离、卡片反馈和协议核验 5 组，v0.10.77 增加附件清单、移除、迟到回执与原生审查 4 组，v0.10.78 增加阶段进度、进度写入竞争、慢操作与首条输入 4 组，v0.10.79 增加普通附件清单、批量选择、补充要求和会话隔离 4 组，v0.10.80 增加有效重试和快速翻页重开 2 组，v0.10.81 增加卡片更新通道 1 组，v0.10.82 增加点击先于回执 1 组，v0.10.83 增加持续目标、独立请求诊断、原生回顾、Antigravity 规划只读权限及稳定性 8 组，v0.10.84 增加分支来源、异常续接、目标收尾、卡片补发、私聊技术内容、文件审批、日志脱敏、首次会话隔离、原文传递、平台边界、提交回执、持续目标附件、首轮图文、追问、定时附件、文档读取与追加交接 17 组，v0.10.85 增加真实消息表示、纯附件分流、转发图片、等待卡并发和跨模式组合 6 组，v0.10.86 增加独立请求并发、空闲超时、追问记忆、规划选择、大批附件、命令对照、参数保留、私聊容量及原件传递 9 组，v0.10.87 增加音频能力、容器识别、文本引用和附件回执 4 组，v0.10.88 增加原生插问续接、生命周期、工具面板和客户端边界 4 组，v0.10.89 增加原件对照、跨模式传递、图像和原生引用 4 组，v0.10.90 增加模型恢复、审批、工具终态、沙箱继承、原生重试与故障分类 6 组，至此共 183 组。0.10.94 纳入 12 组 H91、5 组 H92、11 组 H93 和 4 组 H94，共 215 组。这是历史回归清单的条目数，不能据此推断本次实测覆盖率。压缩原件、承接标题、摘要复核和目录快照分别扩展 H70-01、H70-03、H70-06 和 H70-04。跨日补跑、领取前取消和脚本中止恢复分别随 H68-10 和 H68-05 复查。表中级别用于安排复测，按本次影响可以上调。

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| H60-01 | P1 | 飞书收一条列表中嵌套引用的回复 | 手机与桌面都显示完整引用，保留两端渲染结果 |
| H60-02 | P1 | 让 Emoji 恰跨卡片的字节截断处 | 各片可独立解码，无半个字符或乱码 |
| H60-03 | P2 | 组合缩进代码、窄表格、波浪线围栏、带括号的文件路径和超长会话列表 | 核对各片缩进及围栏、表格和路径，序列化后每卡不超 28 KB，页脚引擎与切换控件正确 |
| H60-04 | P1 | 分别下载真实 JSON 附件与 HTTP 200 的业务错误响应 | 附件字节一致，错误响应被报告且未作为附件保存 |
| H60-05 | P2 | 让幂等下载和无幂等键的发送各遇一次瞬时中断 | 请求记录显示下载有限重试，发送结果不明时不重复发出 |
| H60-06 | P1 | 隔离环境中让卡片事件监听进程退出 | 退避后恢复，主消息流不中断，同一点击只触发一次 |
| H60-07 | P2 | 并发刷新并关闭卡片，另模拟回复提交后回包超时 | 刷卡顺序正确，终态唯一，不换发送方式重复回复 |
| H60-08 | P2 | 三个附件中仅第二个下载失败 | 两个有效附件均可用，失败项可定位 |
| H60-09 | P1 | 分别点击快捷面板和已结束任务的停止按钮 | 前者只停本聊天当前任务，旧卡不会停止新任务 |
| H60-10 | P2 | 在测试会话中重复发起重置，分别用有权和无权的测试身份操作 | 有效事件各自去重，确认只生效一次，身份判断与群聊规则一致 |
| H60-11 | P1 | 桌面批量设置默认模型，再由飞书保存新值并重启 | 目标 Bot 下一轮实际模型与最后保存值相同，其他 Bot 不变 |
| H60-12 | P1 | 在支持的模型选择 `ultra`、`persistent`，再切回旧模型 | 桌面、卡片及实际请求档位一致，旧模型只显示支持的选项 |
| H60-13 | P2 | 查看 `/goal` 按钮与 `/model` 状态，在延迟停止前让旧任务完成 | 按钮可用，沙箱显示与运行值一致，延迟操作不影响新任务 |
| H60-14 | P2 | 运行中新增同一共享范围的 Bot，再从旧 Bot 切入它的可共享会话 | 允许的会话可续接，范围外绑定不变 |
| H60-15 | P2 | 在隔离数据中按已知的 8 位纯数字会话 ID 请求删除预览 | 按精确 ID 命中，预览不改数据，取消后记录仍在 |
| H61-01 | P1 | Antigravity 后台任务正常结束后在保活期内续聊，再以保活关闭作对照 | 前者复用健康进程并释放旧租约，后者正常退出 |
| H61-02 | P2 | 在手机端打开支持 `persistent` 的模型卡片 | 文字完整可点，实际档位匹配 |
| H61-03 | P2 | 在模拟上游返回 `upstream_error` | 提示上游异常与重试方式，日志可归因 |
| H62-01 | P1 | 发送无后缀图片、语音、视频、PDF 和普通文件 | 按文件内容识别类型和扩展名，普通文件保留原名 |
| H62-02 | P1 | 三引擎各发无后缀和后缀错误的无字彩图 | 首轮原生载荷类型正确，颜色及位置答对，未用 OCR，保留 L5.1 记录 |
| H63-01 | P2 | 批量分配 Antigravity 渠道后再开一轮 | 配置时间更新，旧默认值不覆盖新渠道 |
| H63-02 | P2 | 从抽屉刷新第三方渠道的模型及推理档位 | 请求命中所选渠道，原生默认与最高可用档位都保留 |
| H63-03 | P2 | 不传自定义路径，等待 Claude CLI 异步探测结束 | 能识别已安装版本，找不到时有明确原因 |
| H63-04 | P2 | 用 `manual` 创建 Claude 测试 Bot 并查看批量预览 | 预览、保存和实际启动三个环节均保留选择 |
| H63-05 | P2 | 预览接管分别处于可用、待处理和阻断状态的脚本 Bot | 数组中各条目及阻断原因均能显示，数量相符 |
| H63-06 | P3 | 刷新日志筛选框，预览渠道变更，再清空隔离工厂队列 | 保持光标和筛选，引用及变更范围正确，清空数量与原队列相符 |
| H63-07 | P1 | 分别测试缺少一个引擎的批量重启、单次刷卡失败、含 BOM 的配置 | 停机前发现缺失依赖，后续刷卡可继续，配置仍可读 |
| H64-01 | P1 | 在热会话压缩、读写 Goal、切换模型后续接 | 同一线程只用一个写入进程，无写锁冲突 |
| H64-02 | P1 | 切到需更换热进程的配置并连续发出请求 | 时间线显示旧进程先退出，新进程才接管 |
| H64-03 | P1 | 令首次压缩失败，3 秒后在同一张卡片重试 | 第二次进入处理，快速连点不重复执行 |
| H65-01 | P2 | 连续做两次短探测，再模拟一次版本查询失败 | 探测不启动 MCP，成功版本可复用，失败后可重查 |
| H65-02 | P2 | 分别切至已验证、目录外、刚失败的目标 | 前者无冗余测活，后两者重验并显示进度，核对请求次数 |
| H65-03 | P2 | 连用 `/model`、`/provider` 和 `/effort`，再等目录缓存失效 | 同范围复用目录，过期后重查，记录命中标记与耗时 |
| H65-04 | P2 | 切换后分别在空闲和有任务时预热 | 空闲时下一轮命中热池，忙时不重复拉起进程 |
| H65-05 | P2 | Claude 同时拉取模型列表和能力，延迟其中一路 | 时间线显示并行，单路失败不丢另一路结果 |
| H66-01 | P2 | 在 Codex 未发言时 A → B → A | 恢复原线程且无多余冷启动，按 L5.1 核对切回用时 |
| H66-02 | P2 | 在隔离环境触发一次账号状态刷新 | 短进程不带 MCP，正常对话的工具配置保持原样 |
| H66-03 | P2 | 发送已有排队序号但实际未排队的附件 | 不因序号额外执行 `mget`，确需补取时仍能拿到附件 |
| H66-04 | P2 | 分别触发新建、重置、确认删除、压缩、继续与重试 | 前四者不多发锚点消息，后两者仍保留原关联 |
| H66-05 | P2 | 直连发送带嵌套字段、引号、中文的卡片 | 到达直连层时仍为对象，接收端结构与原文一致 |
| H66-06 | P2 | 向长记录尾部追加压缩事件，再更新侧栏文件 | 增量结果与完整读取相同，文件变化后不会沿用旧缓存 |
| H66-07 | P2 | Antigravity 用同一配置续接，再换模型 | 相同配置不重复下发，换模型后实际强度仍正确 |
| H66-08 | P2 | Claude 和 Antigravity 开新一轮时延迟旧会话写盘与退出 | 新轮可开始，旧会话最终落盘，旧结果不串入新轮 |
| H66-09 | P2 | Claude 连续读取会话摘要及模型能力，再切换账号 | 不反复全量读盘，能力结果随账号隔离，慢探测不阻塞已完成响应 |
| H66-10 | P2 | 一条消息发送 5–10 个公式，打乱上传完成顺序 | 页面复用、公式位置正确，记录用时及临时文件清理结果。让第 2 个上传先于第 1 个返回，第 3 个失败，核对可复制源码的顺序、后续普通消息与原文回退 |
| H66-11 | P2 | 同时冷启 20 个测试 Bot | 进程跟踪无逐 Bot 同步 WMI 启动，按 L1.5 对比耗时 |
| H66-12 | P1 | 空闲停机时分别允许和模拟丢失文件通知 | 两种情况下都能收到停止请求，退出回调完成，无残留子进程 |
| H66-13 | P2 | 并发刷新 Bot 列表，更新事件文件，再定向重启一个 Bot | 重复查询能合并，新状态可见，非目标进程不变 |
| H66-14 | P2 | 有缓存时延迟一个模型源的目录响应 | 桌面可用，其他渠道正常就绪，迟到的结果只更新对应渠道 |
| H66-15 | P1 | 多个 Bot 恢复与配置重载并行，混入一个忙碌 Bot | 忙碌实例不被打断，恢复结果与实例逐名对应，队列最终清空 |
| H66-16 | P2 | 并行检查多个 MCP 和模型源，保存 Antigravity 渠道 | 记录并发上限和耗时，慢项不吞其他结果，保存只建一次 ACP 会话 |
| H66-17 | P3 | 展开面板跨过两次 10 秒轮询，连续输入搜索词 | 展开与焦点保持，最终列表符合最后一次输入 |
| H67-01 | P1 | 按 L2.5 模拟旧进程异常退出，再以会话被写入作对照 | 只恢复归属明确且未变化的原会话，历史不变，不重放旧指令 |
| H67-02 | P0 | 按 L2.5 让当前 Bot 工作，再等待空闲，另测停机前突然来新任务 | 先测得已知任务，忙时不安装，空闲后复核身份和任务，出现新任务就中止 |
| H68-01 | P0 | 同时提交重启和保存，后台恢复检查排在队尾 | 两项操作完成，后续恢复检查可运行，队列归零 |
| H68-02 | P0 | 分别在客户端与脚本预检时破坏任务记录、变更 PID、停机前新增任务 | 两条路径都阻止安装，首次无 Bot 安装可正常通过客户端预检 |
| H68-03 | P0 | 附件下载、独立命令、定时派发或侧边事件在途时触发条件停机 | 忙时拒绝，完成后可退出，拒绝和超时都不转强停 |
| H68-04 | P0 | 让安装器同步抛错、立即报错、延迟或重复回报错误 | 每次失败只回滚一次，重新提供服务且可再次预检 |
| H68-05 | P1 | 一项快速拒绝、另一项慢停，另测 Windows 脚本中途取消、恢复清单被短暂或持续占用。在临时文件刷盘后、首次替换失败后及延时重试期间分别更换清单 | 等待停机结果后恢复原在线实例，保留本次标识。失败项单列，写入重试不再拉起已恢复的实例，持续占用时原清单可读，错误不披露文件路径。发现批次更换时不得覆盖或清空新记录 |
| H68-06 | P1 | 去重锁成功，摘要写盘失败，重送同一事件并投递新消息 | 原事件进入队列一次，重送不重复执行，新消息可处理 |
| H68-07 | P1 | 点任务 A 的停止或停止并清队，在执行前切入 B | B 不被停止，B 的排队消息保留，对照组仍可停止 A |
| H68-08 | P1 | A 附图后再存图 B，重试 A 或触发定时消息，另测原图撤回和失效 | 重试只带 A 的附件，失效时提示重发，B 和回执留给下一条手工消息 |
| H68-09 | P1 | 任务表截断、结构损坏、编号冲突或含单条坏任务时新增任务 | 明确失败，原始字节不变，空目录可正常新建 |
| H68-10 | P1 | 同时到期三项，首项回写失败、期间暂停或删除下一项，另测跨日补跑 | 未派发任务仍可领取，已暂停或删除的任务不再领取，最近 6 小时最多补最后一次且间隔不漂移 |
| H68-11 | P1 | 通过托盘和忙碌提示框分别仅退出界面 | 使用内置代理时保留代理及托盘并可重开窗口，无代理时可退出界面进程 |
| H68-12 | P2 | 读取在线名单失败或部分实例拒绝完整退出 | 提示失败项并取消退出，已停实例尝试恢复，代理不关闭 |
| H68-13 | P2 | 预检较慢时快速点两次安装 | 预检和安装各启动一次，预检失败能重试 |
| H68-14 | P2 | 先发文字再发图片，打乱下载完成次序 | 文字只消费其序号以前的附件和回执，后续失败提示仍送达 |
| H68-15 | P2 | 轮询在途时进入输入框或抽屉，另测连续强刷 | 草稿不丢，较弱的在途刷新后只补一次强刷，调用者收到新值 |
| H69-01 | P1 | 模型已缓存，目标官方账号失效，分别切换当前会话和保存默认值 | 重新验证目标账号，失败保留原绑定、模型和默认值 |
| H69-02 | P1 | 模拟凭据刷新拒绝、返回过期凭据、目录 HTTP 401、空目录及只有隐藏模型 | 登录失败提示重新登录，错误中无凭据。没有可用模型时不切换 |
| H69-03 | P1 | 原图文同时包含两套正文，连续点两次重试 | 仅一份正文和原附件，新卡片编号不用于下载，撤回后拒绝复用 |
| H69-04 | P2 | 分别返回 234003、403、EOF 及其他失败 | 用户提示和模型收到的说明一致，只有明确网络错误提示网络波动 |
| H69-05 | P1 | 分别在初始化和 `turn/start` 收到登录拒绝，点重试，再发一条无关消息。另测请求超时 | 不捎带已失败的图文，其他真实待发输入保留。结果不明时不自动重放 |
| H69-06 | P1 | 跨渠道切换带旧峰值的线程，另模拟保存失败 | 成功时清空旧用量，保留跨渠道承接信息。失败恢复原绑定及原用量 |
| H69-07 | P2 | 三引擎分别查看长会话与空会话，覆盖旧 pb 和缺失记录 | 统一显示时间来源、大小和窗口，仅按当前窗口建议，列表日期不冒充原生时间 |
| H69-08 | P0 | Windows 升级前关闭交互桌面访问，再测试正常桌面及启动脚本退出 | 无可用桌面时停机前中止。可用时通过 Explorer 启动，退出脚本后客户端与 Bot 独立运行 |
| H70-01 | P1 | Codex 在切换已完成和待首轮两种状态下确认删除 | 逐一核对关联的活跃、历史、归档记录及镜像。未选中的文件和数据库行保持原状包括 `.jsonl.zst` 和同号的无关文件。 |
| H70-02 | P0 | 用删除标记、未标记、存活、仍有归档文件、排队任务作对照 | `/delete residue` 仅主用户私聊预览，确认码仅用一次。按 ID 核对历史、回合元数据及旧索引，不误删存活记录 |
| H70-03 | P2 | 渠道切换成功、失败、共享、置顶与手动命名分别检查 | 仅改承接默认标题。新线程首轮成功且安全条件满足时由原生接口归档前一线程，保留原始文件同时验证默认关闭全量同步时的单次归档、恢复及预览字段，首条消息保持不变。 |
| H70-04 | P0 | 在快照预览后改变历史、身份、文件范围或绑定，并用旧卡片和链接目录验证 | 拒绝过期确认、越界、部分 ID 和异常范围。不得清理其他会话或目标文件确认前更新子目录中已有文件也应中止。 |
| H70-05 | P1 | 累积 65 个渠道关联并重复绑定相同 ID | 历史去重，超过 32 项仍保留，预览与确认一致 |
| H70-06 | P1 | 反重力混合受管 CLI 与桌面记录，模拟忙碌与数据库写失败 | 保护客户端侧栏对话。错误可见，失败时保留绑定供重试摘要单独变化和删除被忽略也应拒绝成功回执。 |
| H70-07 | P0 | 两个 Bot 跨目录切换后删除，另测未选绑定、旧副本与失效快照 | Claude 和反重力共享清理不跨用户、不越过受管目录，旧副本不会恢复或重新落盘 |
| H70-08 | P0 | 从已运行的 Bot 环境启动另一个受管实例并提供独立输出路径 | 自动生成的浏览器目录不被其他 Bot 继承。用户指定的独立目录仍有效 |
| H71-01 | P0 | 模拟密钥替换被拒、解密暂不可用及恢复 | 旧密文和内存值保留，无临时密钥残留。可重新读取并成功换新 |
| H71-02 | P0 | 写入中断、空间不足、短写、文件占用、Bot 配置及数据迁移提交失败 | 文件始终为完整旧值或新值。原有配置可用，故障解除后可重试，重复迁移保持一致 |
| H71-03 | P1 | 三引擎重载队列、信任列表及在途状态分别放入带 BOM 的配置和损坏样例 | 合法配置能用，结构异常时不覆盖原文件。损坏的在途状态不能当作空闲 |
| H71-04 | P1 | 三引擎分别预览八位纯数字 ID、冲突 ID，Codex 复核跨工作区的列表序号 | 保留前导零，拒绝歧义与 ID 混排，不把 ID 当成序号。删除预览沿用最近列表的工作区范围 |
| H72-01 | P0 | 同号的本机、云端、其他线程并存，预览后更名、重建、占用或更换主机类型 | 仅移除本机对应行并更新目录版本，范围变化时保护全部原件。回写的已删索引可再次预览 |
| H72-02 | P0 | 用个人目录、项目原件、共享绑定、活跃任务、非空目录和零步 CLI 摘要作对照 | `/delete empty-cache` 仅主用户私聊可见。与 residue 确认码不通用，确认前重查，只能移除受管空条目 |
| H73-01 | P1 | 从旧版升级到飞桥，核对单翼图标、侧栏、窗口、托盘、快捷方式与卸载项 | Windows 保留 appId、可执行文件名、安装路径和数据根目录。核对旧快捷方式兼容、新图标多尺寸、窄窗口不换行、Ubuntu 路径及启动项 |
| H73-02 | P0 | Codex 主用户私聊预览闲置空会话，模拟未命名、已命名、占用、输入、历史、文件变更、链接和磁盘写入失败 | `/delete empty-cache` 只移除当前 Bot 当前私聊已预览的闲置空记录。保留当前会话、用户设置与历史。一次性确认，异常时内存与磁盘均保留 |
| H74-01 | P0 | 主人卡片被转发、原任务结束、会话或渠道已换、确认连续点击、表单过期 | 不泄露私聊差异。只能给原任务补充要求，操作只消费一次，变更范围时拒绝执行 |
| H74-02 | P1 | 同时运行主请求和临时插问，取消独立请求，规划中调整一次再确认 | 插问不进入主队列、不改主记录。仅新方案能执行一次，取消时清理在途标记 |
| H74-03 | P1 | 分别测受限文字操作、原会话规划、已有授权下的插问。核查临时请求退出和分支 ID | 回顾、审查与解释仍隔离。计划按 H92 和 H93 验证原生模式与执行边界。Claude 插问无工具且不持久化。主人插问可按引擎权限使用已有工具，原会话不被续写 |
| H74-04 | P0 | 原始变更含示例凭据字段、系统密钥文件、超长行、嵌套围栏，跨会话点旧补丁 | v0.10.84 起主人私聊可查看普通配置字段。系统密钥文件和不完整补丁不可下载。只导出所选会话可见内容，临时补丁随投递清理 |
| H74-05 | P2 | 对照消息、卡片消费者和事件总线，模拟重启后总线复用、无关进程、采样器子树与专用计数器缺失 | 总线只计一次，能按唯一归属补计并核对各 Bot 中的最大进程数。排除无关进程和采样器，缺测不能记零 |
| H74-06 | P2 | Windows 短暂占用 Firecrawl 的状态文件，另测持续拒绝替换与 JSON 序列化失败 | 短暂占用可恢复，持续占用时有限次重试并报错。旧状态不变，临时文件清理 |
| H75-01 | P0 | 输入卡与聊天框交替提交，含计划追问、调整、目标确认和主任务切换 | 只消费一次，取消或失效不自动执行，补充不误投，普通聊天可恢复 |
| H75-02 | P0 | 10 条等待消息翻页、列表变动、单条移除、批量确认后有新消息 | 只移除指定聊天及入队序号，预览变化时拒绝清空或停止，运行中消息不能被单条移除 |
| H75-03 | P1 | 先进度后正文，叠加请求在途、更新冲突与终态 | 首段非空正文优先且串行投递，后续继续合并，回执统计无正文 |
| H75-04 | P2 | 先闲聊后明确需求、敏感格式、手工命名与历史会话 | 标题本地生成，手动标题和已有历史不改，不增加模型请求 |
| H75-05 | P1 | 正常、失败、中断、有无差异及高上下文各渲染一次，切换后点击旧卡 | 按状态展示按钮，查看原因不重试，旧继续与旧重试不转交到另一会话 |
| H76-01 | P1 | 对三个引擎发起插问及追问，检查主任务、对话、图片和工具 | 保留主任务。Codex 可接着指定回答追问，Claude 沿用近期问答且无工具，反重力 CLI 每次独立提问。v0.10.84 起反重力也可在指定回答上点「继续插问」带入历史与附件 |
| H76-02 | P0 | 先发文件再用命令，先开卡再发图文，调整、重复确认及撤回 | 只使用指定资料，旧确认无效，重复点击只入队一次，文件撤回、改变、不可用均停止 |
| H76-03 | P0 | 文件未下载完成时提交短表单，跨聊天、跨渠道、会话变化、过期重放、部分下载失败，在首个原生编号返回前打开队列 | 补充只给原任务，校验失败不执行。仅接受同一在途任务首次绑定自身编号，不允许变更已有编号、工作区或账号 |
| H76-04 | P1 | 三引擎分别查看帮助，延迟关闭临时客户端，检查卡片投递顺序与指标 | 帮助按实际接口区分。结果就绪即可投递，进程回收后才清除在途记录，计时不含问答原文 |
| H76-05 | P1 | 隔离 Home 建源会话，用真实 CLI 和本地回环模型检查历史标记、图片、文件读取与临时会话 | 核对 Codex 临时分支和只读计划、Claude 无工具插问及计划读文件、反重力 ACP 分支。拒绝复用父 ID 和静默模型回退 |
| H77-01 | P1 | 三引擎打开计划，传多个文件，在短表单提交。调整时替换原附件后再确认 | 同一张清单更新，表单不被回写。只传最终选择，确认仅入队一次，原文件保留 |
| H77-02 | P0 | 重名、超长名称、跨页移除、下载中移除、撤回、换渠道、换操作者或旧卡重放 | 清单只识别当前有效的私聊与附件，误操作不影响另一份资料。回调不含文件名、路径或资源密钥 |
| H77-03 | P1 | 延迟或拒绝清单更新，模拟一个文件下载失败，再测提交、无附件及运行中补充 | 异常项可移除。旧卡不能覆盖新卡，未完成的清单回执不阻塞模型，纯文字无清单请求 |
| H77-04 | P1 | 真实 Codex CLI 与模拟模型审查变更，另模拟不支持、超时、错误线程、授权失败及缺终态 | 原生只读审查仅消费匹配结果，不重复回答。仅在接口明确拒绝受理时回退，其他失败不自动重发 |
| H78-01 | P1 | 三引擎私聊插问与计划，另测回顾、解释、审查及选择，模拟工具和长静默 | 阶段和秒数来自独立请求，过往消息及其他线程不触发刷新。只显示预定义字段，计划等选择时给出提示 |
| H78-02 | P1 | 延迟首卡、进度回执和关闭，模拟取消、连续失败、会话切换、密集事件及短回答 | 快答无额外进度写入，完成优先，晚到的进度不覆盖答案。取消后无新刷新，不重复提交或影响主任务 |
| H78-03 | P2 | 主人私聊与未授权场景分别测试快慢命令、晚到卡片及处置 | 快速返回不发提示，慢操作可见名称与等待时间，等待结束后关闭。无效点击不引发执行 |
| H78-04 | P1 | 全空状态首条插问或计划，比较首次保存与重读前后的会话标识，另改账号及工作区 | 仅缺省可选字符串与空值等价，首条有效，实际身份和线程变化仍使旧卡失效 |
| H79-01 | P1 | 正在插问时再点一次，单独发四份 PDF，移除一份后提交。另测多语言富文本、同名分页、过期、旧卡与重看清单 | 旧版曾直接拒绝第二张卡。新卡可核对并只提交选中的三份。第一条插问和普通暂存均不取用这批附件，整批操作不误移后来上传的文件 |
| H79-02 | P1 | 一条富文本有一份下载失败，普通回执发出前后分别打开表单。另测超出 12 份、重复打开、提交与等待下载时取消 | 失败项只显示一次，移除前不提交残缺资料。完整的第 13 份可正常选用，成功项可保留，取消后不会提交，原消息保留 |
| H79-03 | P0 | 三引擎分别测试按钮、未选附件、斜杠、等待时更换任务、引擎拒绝、回执丢失及移除沿用的附件。先发两条消息，再让新文件先完成接收 | 只提交明确选择。合并时提示影响范围，展开后旧按钮按原文件定位，失效的整批按钮不误删。直接命令保留顺序认领，任务切换不会改投，已发出的资料不回流 |
| H79-04 | P0 | 切换会话与下载交错、首卡迟到及延迟补充事件 | 切回原会话可取用原附件，其他会话不能取走。迟到表单失效，补充事件不关闭另一张输入卡 |
| H80-01 | P0 | 走真实卡片事件处理入口，失败后移除一份，在三秒内重提。重放首个事件，再快速重复提交和确认 | 拒绝时没有模型请求，新的合法重试只交三份，已受理请求和确认不会再次生效 |
| H80-02 | P1 | 原卡取消后立即重开，第一页到第二页往返两次，期间重放旧事件 | 新点击立即生效，同一事件只处理一次。翻页和重开都不调用模型 |
| H81-01 | P1 | 对同一已发送卡片连续更新进度、附件和结果，模拟无密钥、身份切换、认证过期、429 和写出后断线 | 飞书和 Lark 的 Bot 支持直连 PATCH，结构与原消息 ID 正确。未配置时保留 CLI。用户身份、预演和其他路径不走此直连分支。写出后结果不明不经 CLI 重放同一更新 |
| H82-01 | P0 | 模拟清单显示早于回执，移除后立即提交，另验超时重试、更新失败重发、旧卡、换会话和答案刚出现就继续插问 | 仅等待相关投递。核验消息编号后按原文件处理，并发表单核验失败不提交。超时可重试，重复事件不执行，未选文件不进入引擎，其他聊天可继续 |
| H83-01 | P1 | 启动 Codex `/goal` 并注入旧恢复快照（清除/暂停）与他线程干扰，另测建卡或租约失败 | 旧快照不中断活跃目标，`active-runs.json` 持续保持直至确认终态，异常启动时释放运行记录 |
| H83-02 | P1 | 用真实卡片渲染器运行多轮 `/goal`，覆盖计划进度、长命令静默 8s 心跳、跨轮切题与超长正文 | 阶段、工具状态和累计耗时持续刷新，单卡不超 28 KB，最后收尾后才关闭流式模式 |
| H83-03 | P1 | 三引擎模拟鉴权、权限拒绝、额度、超时、网络断开与空回复等独立请求失败 | 卡片按真实原因分类并附带最后阶段与诊断编号，不误报笼统的“检查模型/登录/额度”，晚到进度不覆盖错误 |
| H83-04 | P1 | 分别测 Codex 与 Claude 回顾的原生历史、回退、长文本、非 JSON、认证及额度失败 | Codex 仅取近期公开文字，回顾正文不加结构化输出要求，不按 700 或 200 字截取。Claude 优先原生 `/recap`。读取失败不得绕过鉴权或重复提交 |
| H83-05 | P1 | Antigravity 规划验证原生 ACP、跨工作区读取与搜索、未选文件、系统密钥、非主人、写入、命令和权限变化 | 规划不注入工具代理。额外审批须由核验过的主人单次决定。保护未选附件与密钥，不从普通执行推断规划授权。另见 H104 的单独授权。不同意、未授权、渠道拒绝与密钥保护须可区分 |
| H83-06 | P2 | 模拟飞书卡片更新连续返回 `300308`，随后恢复并调用终态 `flush()` | 流式 `update()` 按指数退避避免高频重打，成功后清零计数，显式终态 `flush()` 不受流式退避阻塞 |
| H83-07 | P2 | 模拟主事件消费者输出正常 `[event]` 启动横幅以及重启窗口 `another event bus is already connected` | 正常启动信息记 `INFO` 不污染 `WARN`；远程总线冲突先做有限退避重试，耗尽后才记录 `ERROR` 并退出 |
| H83-08 | P3 | 触发 `/delete residue` 或 `/confirm` 正常业务校验提示 | 日志记 `WARN` 且不刷完整异常堆栈，用户仍收到明确提示 |
| H84-01 | P0 | 预览和确认删除父会话、关联历史与残留时，用原生分页分支、归档、镜像、并发创建及损坏首行作对照 | 核对 `forked_from_id` 和 `history_base.thread_id`。依赖出现或无法核实则不删原件、历史、索引和绑定。真实 CLI 在重启后仍能读取父子两轮，单独删除子分支不影响父会话 |
| H84-02 | P1 | 回放 `invalid paginated history lineage` 和 `missing source rollout` | 保留分支和原有历史。提示恢复源记录或 `/fork summary`，不误导删除，不自动重放或携带失败输入 |
| H84-03 | P1 | 在 `thread/goal/set` 或 `get` 响应返回前排入最后一轮消息，另测连接中断 | 先处理已排队的回合正文再结卡。未确认完整收尾的连接中断不得计为回答成功 |
| H84-04 | P1 | 前一笔进度 PUT 尚未返回，提交终态。进度成功后终态报 `300308` | 返回实际失败状态，按原链路补发一次正文，无并行 PUT。另测正常写入和连续失败 |
| H84-05 | P1 | 三引擎主人私聊用含 `secret:`、`token:` 和 `cookie:` 的示例测试持续执行、队列、附件、计划、插问及回顾 | 原文保留，预览明确标注省略。确认前不执行，回调不携带正文，群聊或非主人不可获取资料 |
| H84-06 | P0 | 对照普通配置、系统密钥文件、二进制、无路径及额外写入请求，分别执行差异预览、导出与真实 ACP 处理函数 | 允许普通配置，明确提示系统密钥文件跳过原因，拒绝不完整补丁导出。额外审批不跳过过滤器，不授予永久权限 |
| H84-07 | P0 | 用随机测试值模拟飞书、反重力、Claude 和自定义 Codex 渠道密钥，检查日志及报错 | 仅替换实际注入值，保留同一行的技术示例。检查父进程移除飞书密钥和 Git 提交扫描 |
| H84-08 | P1 | 同一主人用两个同引擎 Bot，在空池和 128 条历史下首次连发三条消息，重启后再显式切换。三引擎分别验证 | 新聊天只建立一个独立会话，状态、帮助和列表不选中历史。旧版绑定、原生 ID 和重启后的上下文保持。显式 `/switch`、`/resume`、`/new` 和 `/fork` 不受影响，群聊及其他身份不能越权 |
| H84-09 | P0 | 三引擎用相同多行代码、技术字段、缩进、URL、@、组合字符和超长文本，分别从普通消息、富文本、表单、插问、计划、调整、确认、补充、附件、队列、重试、评论和定时任务送入 | 在原生请求边界逐字比对，保留正文和各次调整。命令只消费语法分隔符。撤回或换绑不得误投，重试与定时任务中的斜杠正文不得触发飞桥命令 |
| H84-10 | P0 | 飞书多行表单对照底部聊天框。Codex 原生目标分别提交 4000 与 4001 个中英文字符或表情，另测首尾空白、超时和原文以命令开头 | 表单标明平台限制。飞桥将目标全文送至 CLI。只在原生明确拒绝长度后提供主人确认的单次普通发送。超时不自动重放，目标被原生规范化时提示核对 |
| H84-11 | P0 | 注入本地未发送、CLI 拒绝、上游 HTTP 错误、结构化模型拒绝、连接超时、飞书 230022 和 230025。用本地模拟上游核对反重力长输入 | 按证据说明送达状态，不按回答措辞判拒绝。普通回复和目标补发失败不计成功。目标追加超时不重发，只有原生明确拒绝且原回合已结束时才改用新回合。区分 CLI 收到与模型实际可见，可能裁切时提示风险和文件分段核对办法 |
| H84-12 | P0 | 三引擎先传文件再查状态、开持续执行，或开卡后分条发送、图文混发。覆盖命令、翻页、移除、清空、慢下载、重复确认和迟到附件 | 清单归属唯一，原消息原件保留。选择内容与确认、实际执行一致。确认中不向普通暂存泄漏。Codex 直接 /goal 只下载一次，查询不消耗候选。扁平富文本里的独立资源占位符按原序下载，围栏内示例和首尾空白保留 |
| H84-13 | P0 | 隔离原生客户端观察带图和文档的目标首轮，注入撤回、丢失回执和目标启用失败 | Codex 先接受暂停目标，收到图文回合标识再启用。Claude 识别原生命令，反重力保持目标指令位置。各自首轮包含全部选中路径和可直传的图片。失败分阶段提示，不自动重放 |
| H84-14 | P1 | 检查规划追问、调整、确认、继续插问、重试。替换同长度文件，切换会话或渠道，验证卡片和斜杠命令 | 追问答复保留全文。原生问题仅收文字时，带新附件复核计划再确认。超长插问回答另行发送并保留续问入口。续问只引用所选资料，撤回、替换、过期或越权不得误投 |
| H84-15 | P1 | 定时任务用先发与混发附件，模拟重启、源消息撤回、查询失败、换会话或渠道、本地替换、普通暂存未核对 | 只有主人私聊可绑定现有下载。每次触发核对原消息、用户、会话、渠道和文件，异常停止并提示，不能静默改为无附件任务 |
| H84-16 | P0 | 图片、降级图片、无后缀代码、带字节序标记的 UTF-16 文件、PDF、DOCX、XLSX、PPTX、音视频与无法识别文件混发。反重力跨工作区用默认及接受编辑模式对照同目录未选文件 | 原件字节、原生转换或引用、仅路径分别核对。飞桥不从附件生成额外的提示词。Claude 插问无工具，Codex 规划遵循实际沙箱，反重力规划不为单件上传放开目录，系统密钥与变更防线保留 |
| H84-17 | P1 | 在目标两轮交接、原生尚未就绪、清队列、任务结束与断联时提交带文件的补充要求 | 无回合标识时仅排入同一活目标。区分收到、排队、已提交与未确认。失效或失败明确提示重发，原件保留，不能转给其他任务 |
| H85-01 | P1 | 对照原始消息与 CLI 展平内容，含 Markdown、md、同行图片和文件、语言包装、空段落、视频封面、围栏、URL 和普通文本示例 | 只选一份正文，补齐附件区，去除真实标记。用户正文逐字保留，封面和示例不作为新附件 |
| H85-02 | P1 | 在单件下载异常、同名文件、回查变更、原件撤回、空白提交、有效资料重试及切会话时比较清单和调用次数 | 每个成功项只收一次，资料不完整时停止提交，失败后可核对成功项。新会话不能取到原会话资料 |
| H85-03 | P0 | 同 Bot、跨 Bot 转发纯文字、纯图及混排卡。主任务忙时先开追加或插问，连续转发后提交原文。再测追问、计划、调整、原生追问与目标确认 | 仅纯图普通输入等待文字。打开输入卡时正文、组合图、表格及绘图字段按选取顺序暂存，新要求单独传递。检查原生块、原件字节及接收次数。旧步骤、用量、隐藏列和回调不进入新版回复。卡内命令不执行，释放主任务后普通队列不补发 |
| H85-04 | P1 | 插问、计划和回顾在进度写入中完成。再测首卡过慢、写入超时、另发失败及撤回失败 | 优先等原卡并覆写，另发成功后只撤回本次旧等待卡，失败也不重跑模型。晚到的进度不能覆盖答案 |
| H85-05 | P1 | 三引擎分别回放普通聊天、插问、继续、计划、调整、答复、目标、追加和定时任务。每种入口测单气泡批量、同行混发、先发后混和命令。另测 12 张图 | 纯附件零提交，混发一次提交。核对原文、所有文件、原生图片和本地路径，目标与定时任务遵守各自生效时机 |
| H85-06 | P1 | 同一条双图、三文件和图文消息分别按 CLI 与原始 API 形式回查，在三引擎九种模式依次回放 | 双图加三文件后等待，下一条图文混发带上共六份资料。普通暂存与输入卡不串用，已消费文件不进入下轮 |
| H86-01 | P1 | 同一父会话多路插问、计划、回顾和其他聊天同时开始。用错误身份、原卡、编号与无编号取消，乱序结束。连续发送 24 条带附件的追加 | 每个请求独立登记与清理。取消不误停兄弟或主任务。追加按顺序送入指定活动任务。三引擎的真实客户端分别以回环模型验证父历史和分支隔离 |
| H86-02 | P1 | 三引擎持续产生进度超过 10 分钟，再静默至配置时间。另测关闭超时和退出 | 只按无进展时长中止。卡片刷新、静默提醒不续期。关闭后不因总时长终止，退出清理在途记录 |
| H86-03 | P1 | 同时完成 65 个插问，选择最早的回答追问 22 次，核对历史、附件及取消对象 | 仍有效的入口不被挤掉。Codex 与 Antigravity 沿所选链传递历史，Claude 独立新问与旧卡重建最多带 20 组，当前有效分支由 CLI 管理 |
| H86-04 | P1 | 六轮规划答复中插问，选项超过六个，使用长标签。另测已有输入卡和等待过期 | 选择只提交给原问题。显示预览时提供完整选项，长标签按原文提交，不覆盖既有输入 |
| H86-05 | P1 | 跨过第 12 份资料，观察多次追加、同条混发、移除、定时重验与超长文件名确认卡。测试默认与显式图像数量配置 | 清单与原生载荷不按固定数量裁剪。保留显式配置及字节预算提示。确认卡在 28000 字节内，展示预览不改提交内容 |
| H86-06 | P1 | 对照三种引擎的命令注册、真实 CLI 取样和同名冲突。逐格执行解析并追加未知技能 | 42 个命令与三种引擎的路由一致。原生样本能逐个追溯，不把转交或菜单名称记成真正执行 |
| H86-07 | P1 | 主人私聊与群聊对照 Claude /fast，给 /review 添加多行长要求，向 Codex /compact 加保留重点 | Claude 在私聊收到原命令。审查要求逐字传递，解释请求不串入。无法接收参数时明确未提交，不擅自压缩 |
| H86-08 | P1 | 主人私聊连续暂存 61 份，再以 31 张转发图片、51 MiB 文件、21 MiB 图像、显式限额及飞书 234037 对照 | 核验后的原件不因旧默认值被挤掉、拒绝或降为路径。显式设置、群聊和未核验来源仍受保护。准确说明未取得的原件 |
| H86-09 | P0 | 隔离 CLI 回环核对 PDF 文档、音频和 MP4 字节。重放伪造标记、能力缺失、同路径替换与定时重验 | 原件只能来自本次核验的主人私聊。按原生能力组装内容，不能从普通 JSON 或未核验路径取得传输资格。声明缺失时保留引用，内容变化后不发送 |
| H87-01 | P0 | 支持音频的模型、仅图文模型、目录不可用、切换模型及查询时取消。对比普通、计划、插问、目标和追加的请求 | 仅匹配本次客户端及模型时提交录音字节，其余保留路径。取消不误发，模糊结果不重试 |
| H87-02 | P1 | 混发纯音频 WebM、双轨视频、AVIF、BMP、RGB TIFF、MOV 和 AAC。关闭能力并更换扩展名 | 核对内容块、真实字节和所用类型。保留显式预算和未识别原件，不把 AVIF 当 MP4 |
| H87-03 | P1 | Claude 引用带空格的中文文件名，切换文件提及开关，混发代码、二进制与斜杠命令 | 引用仅限已核验的适用文本，尊重原生设置。侧路不重复，命令保持原文和末位 |
| H87-04 | P0 | 同路径替换图片、音频与文字，重放 JSON，混合上传检查单件和大批量回执 | 失效原件不上传，按清单顺序标明实际输入形式。不暴露正文或绝对路径，不把一次回答当成逐件已读 |
| H88-01 | P1 | 同一插问先发三图，再补一图，再发文字。另测带文本层文档和普通聊天、追加要求 | 续接只添加 3、1、0 张，新旧文档都不由飞桥提取正文。分别报告原生输入和模型请求中的历史，不能据此推断节省比例 |
| H88-02 | P0 | 从较早回答重问、移除一项、撤回、过期、换人或切会话、打开输入后断线 | 原生记录只交接给匹配的下一轮。分支不含后来的回答。移除历史项时不用原线程。失联不盲目重发。清空与过期释放对应资源 |
| H88-03 | P1 | 两条插问同时开始、工具同名乱序完成、错线程事件、慢 PATCH、超长正文、取消 | 只展示实际调用的名称与状态。每个编号计一次。进度中可取消、终态折叠可继续，控制在 28 KB 内，不显示参数、输出、内部推理或凭据 |
| H88-04 | P0 | Codex 临时线程并发与单独取消，Claude 无工具进程和最近 20 组，ACP 恢复能力及临时记录改变 | 保持相同身份、工作目录与权限。错误目标拒绝续接，不关闭兄弟会话或清理外部改动的原生记录 |
| H89-01 | P0 | 两份 PDF 的文字层相同、图形方向相反。使用旧提取器作测试对照 | 原件与文件名逐项匹配，原生文档块保留不同字节，路径指向各自原件，提示词不含提取文字。旧提取器和依赖不随正式包分发 |
| H89-02 | P0 | 三引擎走普通、追加、插问、续问、计划、调整、回答、目标、定时九种入口，混发文本、代码、PDF、Office 和图像 | 逐件检查原生块、引用与路径。正文与历史非附件内容不裁剪，飞桥不把文件内容放入提示词，未选文件不参与 |
| H89-03 | P0 | 核对图像内容、显式限制、伪装后缀、缺少原生能力或来源证明，另验 PDF 和媒体 | 只使用实测受支持的原生输入。图像由 CLI 转换时给出提示，禁止用飞桥转码伪装直传。渠道切换后重验 |
| H89-04 | P0 | Claude 同时发图片、PDF、代码和无工具可读的文件。切换文件提及开关，覆盖命令与继续插问 | 图像之后再放原生引用，原生命令仍位于末尾。仅通过校验的文件提及允许 CLI 自行展开，普通文字、伪造及重放的引用不获得同等权限。引用展开由 CLI 决定。无工具时说明仅路径的限制，不能擅自开放读取权限 |
| H90-01 | P0 | 新建、恢复和派生会话模拟空模型目录，再模拟已知列表中的无效 ID、切换账号、重复空结果和取消 | 只在提交前恢复相同会话一次。保留模型和强度，不重复创建、派生或提交。空结果不替换有效缓存，账号和渠道不串用 |
| H90-02 | P0 | 两条插问各申请一条命令，模拟允许、拒绝、取消、过期、换人、同目录未选文件、密钥和历史重放 | 只给已核验的主人私聊提供单次审批。只读计划保持隔离。审批码不串用，不授予永久权限 |
| H90-03 | P1 | 回放首次即失败、后续取消、无终态和成功混合的工具事件，检查步骤折叠和正文 | 失败和未确认计数准确。终态不继续显示等待模型。保留卡片大小限制与隐私 |
| H90-04 | P0 | 对照桌面直启、普通发送、追加、续接和计划的沙箱与 MCP，模拟额外授权 | 受限线程不提升为完全访问，工作区可写插问沿用对应原生沙箱。受限授权与账号刷新分开 |
| H90-05 | P1 | Codex 发送模型繁忙、未知错误及原生重试信号，末尾送达失败或中断，保留一段先前文字 | 仅明确重试时等待，不添加一次提交。普通请求与目标都检查原生终态 |
| H90-06 | P1 | 输入三引擎脱敏故障样本并核对普通和独立请求 | 区分渠道、模型容量、额度、限流、身份、连接和本地审批。卡片不输出原始工具参数 |
| H91-01 | P0 | 同版 CLI 正常输入与运行中追加对照 | 手工 A 与桥 B 都提交 3、1 张，保留正文和工具目录。单独记录原生历史和辅助请求 |
| H91-02 | P0 | 验证普通、追加和主人插问，其他入口同时执行 H92 | 不注入行为模板，不跨线程授权。记录 Claude 无工具适配和反重力进程开关差异，核对禁用共享服务、同名异配置及不可迁移的工具策略 |
| H91-03 | P0 | 混合文件、原生媒体与原生引用探针 | 原件核验、一份内容、必要地址、读取证据和降级原因分开。不可由桥提炼或伪造读取 |
| H91-04 | P0 | 连续规划、原生追问补图、变更清单与确认 | 在同一原生会话内依次新增 3、1、0，确认不附文件。再次提交失败不能借用上一步受理状态。确认只消费一次 |
| H91-05 | P0 | 主人审批、错人、撤销、两个并行请求与迟到确认 | 按请求 ID 和会话转交。禁止批量或永久代批。原生取消后旧码无效，另一请求保留 |
| H91-06 | P0 | 原生结果、工具和重试状态 | 不展示隐藏推理。失败、撤销和无回执单独标记。原生重试不启动第二轮 |
| H91-07 | P0 | 模拟结果投递失败与不确定的写入 | 原生已受理时无自动重交。凭同一主人及会话取回缓存答案，过期、已领和其他用户失效 |
| H91-08 | P0 | 模拟消息重投、更换事件 ID、监听断线和恢复 | 进程重建前后不重复处理同一消息。卡片与撤回独立。两处记账都失效时不执行 |
| H91-09 | P0 | 默认和显式策略、模型目录、跨渠道保存、损坏 JSON | 不改档、不提权、不切换未知账户，不覆盖损坏设置。新档位按实际目录展示，清空覆盖后继承原生偏好 |
| H91-10 | P1 | 多页历史、并发读与文件替换冲突 | 无任意旧记录截断。缺索引交原生核实，有写入者时不得新开重复任务。写入故障保留原文件 |
| H91-11 | P1 | CLI 协议升级与负对照 | 分别导出 schema、核对流式参数及初始化和 ACP 声明。字段变动触发复核，不能阻止生产流量 |
| H91-12 | P1 | 显式超时、超长帧及分块 UTF-8 | 未设置时不加硬截止。保留长定时器，坏帧和超限帧不泄漏原文，错误指明协议层 |
| H92-01 | P0 | 三引擎计划分别测无历史、可继承、无法继承、调整、全文与确认。输入带 CRLF、命令、代码、JSON | 解码正文逐字相等。原会话不可核对就报告，禁止用近期文字重建计划。禁止隐藏角色、格式与工具脚本，JSON 答案不触发请求。确认入口可查正文、仅一次、无展示回执混入 |
| H92-02 | P0 | 计划先发三图，有原生问题时一边回答一边加图。另测失效分支、移除与纯文字 | 答案按协议回复，新图单独提交，不伪造一句指令。主会话只附新增件。确认前核对当前清单，确认不复发附件 |
| H92-03 | P0 | 对比规划启动参数、工具清单、MCP 配置、实际权限、迟到模式更新、审批撤销 | Codex 用内建 plan。Claude 规划不靠工具列表伪装。反重力主人计划不用自定义代理。不得代签，原生退出审批与飞书确认不得导致两次执行。矛盾模式不交付为可执行计划 |
| H92-04 | P0 | 并行 Codex 规划询问、Claude AskUserQuestion、ACP ask_question 等待后结束、同会话文字答复、跨会话及自动输入 | 仅原生事件开问题卡，文字不能批准工具。等待答复不能标成已完成，不自动回答，不跨线程提交 |
| H92-05 | P1 | 回顾、审查、解释、探测、文档评论和客户端升级对照 | 不再固定输出语言、字数、角色或 JSON。保留可见操作、来源和共享范围。原生能力漂移有检查记录，严格区分 CLI、回环、上游、飞书和安装结果 |

#### H93 原会话计划回归

| 编号 | 优先级 | 操作 | 验收 |
| --- | --- | --- | --- |
| H93-01 | P0 | Codex 用三种沙箱运行普通、计划、调整和执行 | 同一线程。保留实际沙箱和审批。内建计划指令为空值，无工具名单或模板 |
| H93-02 | P0 | 桌面追加、断线、旧线程、账号和执行入口变化 | 只核验最新回合头，不能切换线程、渠道或退到 exec 执行 |
| H93-03 | P0 | 普通文字、原生计划项、取消后发消息 | 只有正式方案可在 Codex 确认。后续普通回合回到默认协作模式 |
| H93-04 | P0 | 新会话首轮并行插问、主消息排队、变更工作目录 | 仅允许已验证的首次绑定。单写者位置按次释放 |
| H93-05 | P0 | 问题、审批与取消同时到达 | 一次性答复，拒绝冒用。只中断原请求 |
| H93-06 | P0 | 缺少主入口、文件变化、按钮重复、正文被替换 | 阻止旧凭据、重放和隐式退回插问。确认不进入普通重试或目标追加 |
| H93-07 | P1 | 并行工具部分失败，输出中含隐私 | 状态逐项呈现，不展示工具原始结果与内部推理 |
| H93-08 | P0 | 三端冷、热恢复，显式与未配置权限 | 核对模式和进程参数。无权自动把持久 plan 切到执行 |
| H93-09 | P0 | ACP 问题、模式迟报和矛盾状态 | 同会话文字回答。后续附加媒体单独受理。矛盾状态不授予执行确认 |
| H93-10 | P0 | Claude 原生 `ExitPlanMode` | 须由主人作答。批准后不可再创建第二张执行确认卡 |
| H93-11 | P1 | Windows 保存空间 Bot 队列时模拟短暂与持续占用 | 只重试原子替换，注册仅执行一次。替换失败时保留旧队列，不残留临时文件 |

#### H94 插问续接、权限与回执

| 编号 | 级别 | 操作 | 通过条件 |
|---|---|---|---|
| H94-01 | P0 | Claude 纯文字及三图加一图各连续追问 24 轮，另开新问题后回点旧卡、清除、过期 | 有效分支只送本轮原文与新附件。第 22 轮不重交历史，20 组只用于重建。失效或关闭释放进程 |
| H94-02 | P0 | 三端无父 ID、父记录不匹配、跨渠道、无历史以及主动回顾 | 临时插问不自动补入主聊天，提示缺失。主动回顾按原路径，未受理消息不作为历史 |
| H94-03 | P1 | 普通、计划、插问和文字回退，正常设置、缺少部分回报、参数冲突与调试开关 | 一致时默认无回执小字，差异可见，不能把 CLI 默认值当成云端已应用，保留真实报警 |
| H94-04 | P0 | 反重力同父分支并行、不同配置目录、主动取消、原生复制失败、过程中切换身份 | 仅同一来源的复制请求串行，回答并发。逐条检查交付，不重放输入。失效不提交，原生授权只由本人处置 |

#### H96 反重力权限范围与待审批提示

| 编号 | 级别 | 操作 | 通过条件 |
|---|---|---|---|
| H96-01 | P0 | 旧配置、改名、新建、旧创建队列、选择均完全执行、主会话、追加、五条插问和续问、规划 | 只有明确选择后才对核验的主人私聊插问启用进程级授权。仅选择普通完全执行时，计划、预览和群聊没有新增授权。检查实际命令效果与原生审批次数 |
| H96-02 | P0 | 切换权限、异步派生期间撤权、账号或会话变化、原生仍发额外请求 | 失效分支不再提交或获批。剩余原生审批由主人单次决定 |
| H96-03 | P1 | 两条审批、并发工具返回、消息断线、答复重放和取消 | 待处理数量与每条回执对应。注明票据最长有效期。不得自动补批或把卡片成功当作消息送达 |

A 类为 CLI 进程开关与 ACP 可用决策。D 类为主人明确选择。E 类包括身份、原生单次授权与旧授权范围。用原生参数保留能力，不能用提示词或自动批准代替。见[验证方法](native-regression-guide.md)。

#### H104 反重力主人规划授权与 1.6.6 附件传输

| 编号 | 级别 | 检查 | 通过标准 |
| --- | --- | --- | --- |
| H104-01 | P0 | 主人私聊单独开启、关闭、重启、切换权限。比较两条连续命令与额外原生请求 | 普通授权、升级和批量预选不推断规划授权。显式开启后原生仍为 plan，提示确认前可能改文件。撤权使旧确认失效。群聊、其他身份及被动预览无新增授权。不得代答原生请求 |
| H104-02 | P0 | 实际 agy 1.6.6 加回环服务，核对规划和普通消息的图片、音频、文档、视频与临界字节 | 每个已验证的内嵌原件仅补一次地址。单块 20 MiB、合计 30 MiB 可用，超出一字节即改链接。未知版本保留原生行为 |

#### H103 Windows 并发接管失效锁

| 编号 | 级别 | 场景 | 验收标准 |
| --- | --- | --- | --- |
| H103-01 | P0 | 两个进程同时回收崩溃进程的共享目录锁，模拟 Windows 短暂拒绝移动和清理 | 同步与异步先移走确认失效的目录。清理只在该次回收的独立路径有限重试。两个进程各新建 20 个会话，无丢失 |
| H103-02 | P0 | 移动时冲突，原路径随后由另一个有效进程接手 | 重新核实持有者，保留新锁及数据。持有者无变化且错误持续时明确报告，不重试释放活锁或重放任务 |

#### H102 跨版本保留执行权限

| 编号 | 级别 | 场景 | 验收标准 |
| --- | --- | --- | --- |
| H102-01 | P0 | 逐项设置 Codex 沙箱、审批、清除单项、重启并恢复旧线程。切换创建预选 | 显式选择单独保存，空项继承，其他 Bot 不受影响。只在新建表单预选，旧队列和旧授权不变 |
| H102-02 | P0 | 混选三端、离线与繁忙 Bot，修改权限后再改名称、模型、账号和开机启动 | 只改已确认的目标。离线保持离线，忙碌排队，空闲安全重载。保留其他设置，独立报告失败 |
| H102-03 | P0 | 原生返回只读、额外审批、进程重启、旧回报、计划、无回报和独立插问 | 最近主会话与保存值分列。差异可见，过期不计，计划限制不当成永久变更。不能自动批准或重放 |
| H102-04 | P0 | 升级、迁移和恢复中分别注入提权、降权、归属变化、损坏数据、旧版无摘要和正常对照 | 校验覆盖离线和待注册队列，异常保留现场并阻止静默套用。正常恢复复核进程和权限，旧授权范围保持 |

#### H101 临时插问与主任务归属

| 编号 | 级别 | 场景 | 验收标准 |
| --- | --- | --- | --- |
| H101-01 | P0 | 主任务制作 HTML，发图插问“这是啥？”，随后断线重连 | 三端先完成插问，主连接保持。新分支保留父记录，首轮单列一次可见操作名及原话。主任务后续没有插问图文和回答 |
| H101-02 | P0 | 继续插问、旧卡重开、无历史、明确另做文件、取消指定分支、普通正文含同名操作 | 只在新派生时发送操作名。无隐藏指令、无自动审批。有效续问只交增量。按实际授权分别检查工具、文件、原线程与兄弟分支 |

来源 A 为各 CLI 和协议的分支及工具能力，D 为用户选择的操作，E 为身份与授权，H 为各层证据不足时保留待查。操作名用于区分当前请求和历史，不增加授权、限制或模型调用。若接入协议提供完整插问模式，按[同版对照](native-regression-guide.md)复验后优先使用。

#### 0.10.99 补充回归（2026-12-26）

分开准备根引擎和桌面工作树。桌面构建不得依赖根目录已安装的包。检查桌面预置引擎的源码及依赖解析位置。附件并发回归使用完成事件和顺序断言，保留冻结下载、恢复和重复回执检查。参见[干净环境与传输回归](native-regression-guide.md)。

Windows 发版在普通目录和具有 8.3 别名的临时目录复验 H84-16、Codex 登录目录与并发目录锁。按[路径测试](native-regression-guide.md)核对实际对象、原始授权、锁令牌和等待时限。已推送的失败标签保留原指向，用新版本重新执行完整发布流程。

与 H96 共用身份、进程及回执条件。按[传输实测方法](native-regression-guide.md)执行。以下为 0.10.99 专项用例，S 与 H 的既有分母按本次确定的验收范围另列。

| 编号 | 等级 | 构造条件 | 判据 |
|---|---|---|---|
| W01 | P0 | 合成凭据、坏 TOML、写满、占用、轮转失败、超长围栏代码块、Windows 多参数 | 进程存活，错误不含原始配置行。分段有进展，参数完整独立。核对标准错误和日志 |
| W02 | P1 | 贴 JSON、群聊带空格提及、重复与排队事件、撤回、核验主人前后转发长卡片。对照显示卡、`json_card`、占位卡、续发分段和新旧版本卡片 | 正文只解包一次，群聊保护保留。预览不能替代完整读取。漏件有提示，撤回、换会话、取消、缺图补发、重复投递和主动再转发分开核对。检查每段实际字节、图文位置和独立回执。不得自动拉取未选段或重跑任务 |
| W03 | P1 | A、B、C → D → 纯文字，单件 20 MiB、累计 30 MiB 及多一字节 | 核对下载、落盘、提交、原生历史与服务请求五层。已验证的 agy 版本只把放不下的块转为原件链接 |
| W04 | P1 | 启动前停止、预检失败、目标追加、已受理后历史保存失败、五条并行插问和续问 | 早停不误伤后续任务。关联不明不重投，预检恢复限定会话。选中旧卡不串入兄弟分支 |
| W05 | P1 | 报错示例与模拟 401 产生相同末行，故意缺失用量，保留工具阶段的累计用量 | 保留文字，状态不确定时明确标识。结构化拒绝、取消与用户配置超时分别验证 |
| W06 | P1 | 晚建卡、末次 PUT 被拒、回执不明、公式换图改变分页、后台结果发送失败 | 明确失败只补发正文一次。未知时取回原答案，原生提交计数不增加，续文完整 |
| W07 | P1 | 旧卡恢复与新任务并发、不同退避时间、监听失败、损坏活动记录、子进程早退 | 不重做旧任务，不把未知状态当作空闲。新任务不被旧快照覆盖。重启后尊重各自等待时间 |
| W08 | P1 | 浏览器登录刷新、手动令牌、渠道变化、目录跳转、环境变量大小写、配置抽屉草稿 | 新旧账号与渠道不串用。目录以本次原生回报为准。草稿与敏感字段分开处理 |
| W09 | P1 | 注册未完成、旧配置损坏、目录重叠、并发索引更新、部分删除和替换文件 | 旧资料仍在。在线实例保有写权。只对通过身份复核的剩余项继续。目标变化须重新确认 |
| W10 | P1 | 可选工具批处理、页面导航、分帧、陈旧设备引用、未知可见性、搜索状态损坏 | 已成功步骤和结果不丢失。失效引用不触发操作，未知结果不重放。分别报告模拟与真机证据 |
| W11 | P1 | 插问 24 轮，旧卡另开、撤回和重新发问，ACP 多文本块 | 可接续时只交增量。另开时保留原话独立块，仅重建选中的可见问答和原件。文本累加计算字节，长文只提示。核对主任务不含插问标记 |

#### 复查依据与已有自动化入口

每份说明可追溯到对应修复。下表测试文件名相对于仓库的 `test/` 或 `apps/desktop/test/`，测试只证明其实际断言。性能阈值、手机显示和真实收发另附现场证据。

| 版本及来源 | 组数 | 引擎测试 | 桌面测试 |
| --- | ---: | --- | --- |
| [0.10.60](../apps/desktop/docs/release-0.10.60.md) | 15 | `v01060-audit-fixes.test.mjs` | `v01060-audit-fixes.test.cjs` |
| [0.10.61](../apps/desktop/docs/release-0.10.61.md) | 3 | `v01061-warm-handoff-and-polish.test.mjs` | 手机另测 |
| [0.10.62](../apps/desktop/docs/release-0.10.62.md) | 2 | `v01062-extensionless-vision-images.test.mjs` | 真机另测 |
| [0.10.63](../apps/desktop/docs/release-0.10.63.md) | 7 | 见 L1 | `v01063-final-audit-fixes.test.cjs` |
| [0.10.64](../apps/desktop/docs/release-0.10.64.md) | 3 | `v01064-app-server-pool-writer-lock.test.mjs` | 卡片另测 |
| [0.10.65](../apps/desktop/docs/release-0.10.65.md) | 5 | `v01065-floating-card-and-provider-speed.test.mjs` | 切换另测 |
| [0.10.66](../apps/desktop/docs/release-0.10.66.md) | 17 | `v01066-full-stack-speed-optimizations.test.mjs` | `v01066-desktop-speed.test.cjs` |
| [0.10.67](../apps/desktop/docs/release-0.10.67.md) | 2 | `interrupted-upgrade.test.mjs` | `restart-selection-ui.test.cjs` |
| [0.10.68](../apps/desktop/docs/release-0.10.68.md) | 15 | `v01068-stability.test.mjs` | `v01068-stability.test.cjs` |
| [0.10.69](../apps/desktop/docs/release-0.10.69.md) | 8 | `v01069-session-and-retry.test.mjs` | `restart-selection-ui.test.cjs` |
| [0.10.70](../apps/desktop/docs/release-0.10.70.md) | 8 | `v01070-delete-history.test.mjs`、`claude-shared-sessions.test.mjs`、`claude-session-deletion.test.mjs`、`cloakbrowser-isolation.test.mjs` | 复核各 Bot 缓存、受管浏览器目录与打包后的引擎 |
| [0.10.71](../apps/desktop/docs/release-0.10.71.md) | 4 | `empty-new-session-lifecycle.test.mjs`、`v01070-delete-history.test.mjs`、`claude-session-deletion.test.mjs` | `v01071-atomic-state.test.cjs` |
| [0.10.72](../apps/desktop/docs/release-0.10.72.md) | 2 | `v01070-delete-history.test.mjs`、`v01072-managed-cache.test.mjs` | 在隔离 Home 中验证 Codex 原生归档、恢复和本机目录隔离 |
| [0.10.73](../apps/desktop/docs/release-0.10.73.md) | 2 | `v01073-empty-cache.test.mjs`、`v01073-feibridge.test.cjs` | 对照旧安装的身份、桌面启动和空记录保护。用临时数据检查失败回滚 |
| [0.10.74](../apps/desktop/docs/release-0.10.74.md) | 6 | `v01074-interactions.test.mjs`、`tools/firecrawl-router/test_server.py` | 真机确认按钮、持久化隔离、原生 CLI 与新版飞书事件监听 |
| [0.10.75](../apps/desktop/docs/release-0.10.75.md) | 5 | `v01075-chat-controls.test.mjs` | 手机输入、队列、首段正文与卡片回执、标题及旧卡 |
| [0.10.76](../apps/desktop/docs/release-0.10.76.md) | 5 | `v01076-native-interactions.test.mjs` | 分引擎插问、资料、身份边界、结果回执、真实 CLI 回环验收 |
| [0.10.77](../apps/desktop/docs/release-0.10.77.md) | 4 | `v01076-native-interactions.test.mjs`、`v01077-native-review.test.mjs` | 清单回调及原生审查，另测真机显示 |
| [0.10.78](../apps/desktop/docs/release-0.10.78.md) | 4 | `v01078-request-progress.test.mjs` | 独立进度、慢操作及新会话保护，另测手机端可见时延 |
| [0.10.79](../apps/desktop/docs/release-0.10.79.md) | 4 | `v01079-attachment-interactions.test.mjs` | 普通暂存、批量附件、补充要求与线程隔离 |
| [0.10.80](../apps/desktop/docs/release-0.10.80.md) | 2 | `v01079-attachment-interactions.test.mjs` | 真实回调入口快速重试、重新打开和往返翻页 |
| [0.10.81](../apps/desktop/docs/release-0.10.81.md) | 1 | `v01081-direct-card-update.test.mjs` | 直连更新、身份与失败降级 |
| [0.10.82](../apps/desktop/docs/release-0.10.82.md) | 1 | `v01079-attachment-interactions.test.mjs` | 点击早于回执、核对中提交与后续输入 |
| [0.10.83](../apps/desktop/docs/release-0.10.83.md) | 8 | `v01083-goal.test.mjs`、`v01083-recap.test.mjs`、`v01083-antigravity-and-stability.test.mjs`、`v01078-request-progress.test.mjs` | 持续目标实时卡片、独立请求归因、原生回顾、Antigravity `/plan` 只读权限及卡片/总线稳定性 |
| [0.10.84](../apps/desktop/docs/release-0.10.84.md) | 17 | `v01084-materials.test.mjs`、`v01084-prompt.test.mjs`、`v01044-cron-jobs.test.mjs`、`v01070-delete-history.test.mjs`、`v01074-interactions.test.mjs`、`v01075-chat-controls.test.mjs`、`v01076-native-interactions.test.mjs`、三个 `v01083-*.test.mjs`、`session-access-control.test.mjs` 和三引擎会话测试 | 分支来源、收尾通知、终态补发、私聊正文、精确脱敏、首次会话隔离、原生输入与回执、全入口附件、解析与降级、目标首轮和定时附件。下方串行清单已包含这些文件 |
| [0.10.85](../apps/desktop/docs/release-0.10.85.md) | 6 | `v01085-attachments.test.mjs`、`v01085-mode-matrix.test.mjs`、`v01078-request-progress.test.mjs` | 覆盖真实报文配对、纯附件与混发、卡片竞争和三引擎九入口 |
| [0.10.86](../apps/desktop/docs/release-0.10.86.md) | 9 | `v01086-native-parallel.test.mjs`、`v01086-native-contract.test.mjs`、`claude-commands.test.mjs`、`v01079-attachment-interactions.test.mjs`、`v01076-native-interactions.test.mjs`、`v01019-batch-attachments.test.mjs` | 并行、取消与回收、配置与空闲、跨入口资料归属和原生能力继承 |
| [0.10.87](../apps/desktop/docs/release-0.10.87.md) | 4 | `v01087-native-attachments.test.mjs`、`v01085-mode-matrix.test.mjs` | 三引擎输入、模型切换、来源校验和附件方式 |
| [0.10.88](../apps/desktop/docs/release-0.10.88.md) | 4 | `v01088-side-sessions.test.mjs`、`v01078-request-progress.test.mjs` | 续接、卡片、取消、隔离与回收 |
| [0.10.89](../apps/desktop/docs/release-0.10.89.md) | 4 | `v01084-materials.test.mjs`、`v01085-mode-matrix.test.mjs`、`v01087-native-attachments.test.mjs`、`v01088-side-sessions.test.mjs` | 文档原件、提示词、引用展开、清单与各入口 |
| [0.10.90](../apps/desktop/docs/release-0.10.90.md) | 6 | `v01090-native-errors.test.mjs`、`v01083-antigravity-and-stability.test.mjs`、`antigravity-acp.test.mjs`、`v01041-lightweight-convergence.test.cjs` | 模型、审批、工具、沙箱、重试和错误 |
| [0.10.91 本机基线](native-regression-guide.md) | 12 | `native-*.test.mjs`、`v01088-side-sessions.test.mjs`、`v01083-antigravity-and-stability.test.mjs` | `native-effort-options.test.cjs`、两项本机 CLI 检查 |
| [本地 0.10.92](native-input-contract.md) | 5 | `v01092-native-intent.test.mjs`、`native-consent.test.mjs`、`antigravity-acp.test.mjs`、`v01088-side-sessions.test.mjs`、`v01083-antigravity-and-stability.test.mjs` | 计划原文、追问、审批隔离、工具配置、跨入口负对照 |
| [本地 0.10.93](native-input-contract.md) | 11 | `v01093-native-plans.test.mjs`、`native-protocol-drift.test.mjs`、`npm run smoke:native-plans` | 原会话、增量附件、执行凭据、模式恢复、审批、旧接口负对照及 Windows 队列 |
| [0.10.94](../apps/desktop/docs/release-0.10.94.md) | 4 | `v01088-side-sessions.test.mjs`、`native-events.test.mjs`、`v01090-native-errors.test.mjs`、`v01083-antigravity-and-stability.test.mjs` | 24 轮、历史缺失、正常回执隐藏、同父复制冲突与单次审批 |
| [0.10.95](../apps/desktop/docs/release-0.10.95.md) | 1 | 桌面端 `antigravity-engine.test.cjs`、`v01063-final-audit-fixes.test.cjs`、`v01066-desktop-speed.test.cjs`、`staged-engine-parity.test.cjs` | 根目录未安装依赖时验证随包引擎、TOML 版本和 ACP 导入 |
| [0.10.96](../apps/desktop/docs/release-0.10.96.md) | 3 | `v01083-antigravity-and-stability.test.mjs`、`native-consent.test.mjs`、`v01088-side-sessions.test.mjs` | `bot-config-editor.test.cjs`、`antigravity-engine.test.cjs` |

先在独立检出目录按[桌面构建步骤](native-regression-guide.md)运行桌面检查，再安装根目录依赖。在仓库根目录复跑这组历史测试。逐个运行测试文件，减少计时用例相互干扰。记录 Node 版本、测试清单、失败和跳过原因。

```powershell
npm --prefix apps/desktop run stage:engine
if ($LASTEXITCODE -ne 0) { throw 'Desktop engine staging failed.' }
$historyTests = @(
  'apps/desktop/test/antigravity-engine.test.cjs', 'apps/desktop/test/staged-engine-parity.test.cjs',
  'test/v01090-native-errors.test.mjs', 'apps/desktop/test/v01041-lightweight-convergence.test.cjs',
  'test/v01087-native-attachments.test.mjs', 'test/v01088-side-sessions.test.mjs',
  'test/v01060-audit-fixes.test.mjs', 'apps/desktop/test/v01060-audit-fixes.test.cjs',
  'test/v01061-warm-handoff-and-polish.test.mjs', 'test/v01062-extensionless-vision-images.test.mjs',
  'apps/desktop/test/v01063-final-audit-fixes.test.cjs', 'test/v01064-app-server-pool-writer-lock.test.mjs',
  'test/v01065-floating-card-and-provider-speed.test.mjs', 'test/v01066-full-stack-speed-optimizations.test.mjs',
  'apps/desktop/test/v01066-desktop-speed.test.cjs', 'test/interrupted-upgrade.test.mjs',
  'apps/desktop/test/restart-selection-ui.test.cjs',
  'test/v01068-stability.test.mjs', 'apps/desktop/test/v01068-stability.test.cjs',
  'test/v01069-session-and-retry.test.mjs', 'test/v01070-delete-history.test.mjs',
  'test/claude-shared-sessions.test.mjs', 'test/claude-session-deletion.test.mjs', 'test/cloakbrowser-isolation.test.mjs',
  'test/antigravity-shared-sessions.test.mjs', 'test/session-access-control.test.mjs',
  'test/v01020-shared-session-restart-persistence.test.mjs', 'test/v01016-latency-warm-defaults.test.mjs',
  'test/empty-new-session-lifecycle.test.mjs', 'apps/desktop/test/v01071-atomic-state.test.cjs',
  'test/v01072-managed-cache.test.mjs',
  'test/v01073-empty-cache.test.mjs', 'apps/desktop/test/v01073-feibridge.test.cjs',
  'test/v01074-interactions.test.mjs', 'test/v01075-chat-controls.test.mjs',
  'test/v01076-native-interactions.test.mjs', 'test/v01077-native-review.test.mjs',
  'test/v01078-request-progress.test.mjs', 'test/v01079-attachment-interactions.test.mjs',
  'test/v01081-direct-card-update.test.mjs',
  'test/v01083-goal.test.mjs', 'test/v01083-recap.test.mjs', 'test/v01083-antigravity-and-stability.test.mjs',
  'test/card-content.test.mjs', 'test/v01030-card-images-and-formula-tuples.test.mjs',
  'test/v01084-prompt.test.mjs', 'test/build-prompt-and-shutdown.test.mjs',
  'test/v01084-materials.test.mjs', 'test/v01019-batch-attachments.test.mjs',
  'test/v01042-video-and-batch-intake.test.mjs',
  'test/v01085-attachments.test.mjs', 'test/v01085-mode-matrix.test.mjs',
  'test/v01086-native-parallel.test.mjs', 'test/v01086-native-contract.test.mjs', 'test/claude-commands.test.mjs',
  'test/v01044-cron-jobs.test.mjs', 'test/v01044-doc-comments.test.mjs',
  'test/v01044-interaction-foundation.test.mjs', 'test/scheduler-and-commands.test.mjs',
  'test/antigravity-acp.test.mjs', 'test/three-engine-native-parity.test.mjs', 'apps/desktop/test/native-effort-options.test.cjs'
)
$historyTests += @(Get-ChildItem -LiteralPath 'test' -Filter 'native-*.test.mjs' -File | ForEach-Object { $_.FullName })
& node --test --test-concurrency=1 @historyTests
if ($LASTEXITCODE -ne 0) { throw 'Historical regression tests failed.' }
```

<a name="scenario-cases"></a>

### L5.6 故障演练表

**运行边界**。用独立测试实例、临时目录、模拟上游和可丢弃的安装环境。断电用隔离进程中断模拟，磁盘满用写入失败或限额卷模拟。只在已获授权的测试聊天中验证收发。不得改动在用的 Bot、用户会话库或主机网络来制造故障。保留脱敏前后记录，核对临时数据和进程已清理。缺少环境或授权时填“未验证”。

**每组都跑对照**。先让正常请求成功，再施加表中条件，解除后发一个不同编号的新请求或重读状态。保存触发时间、请求编号、尝试次数、终态、恢复耗时及前后差异。先确定本次超时和重试上限，超过上限仍无明确终态即失败。静态断言、模拟运行与真机收发分别标明。

#### 消息、附件与控制命令

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| S01 | P1 | 同一事件分别在排队前、运行中、完成后及正常重启后再次送达 | 按事件 ID 查到一次执行、一个终态，另一个新事件能正常处理 |
| S02 | P1 | 排队期间撤回消息，延迟其附件到达 | 撤回任务不启动，下一轮不携带旧附件 |
| S03 | P1 | 同一会话先发图片再发文字，交错发 `/steer`、`/clearqueue` 和新消息 | 已清除内容不再投递，保留的附件只归属预期轮次 |
| S04 | P1 | 对三个引擎分别验证 L1.4 命令、别名和不适用分支 | 对照 `src/commands/parser.mjs` 逐项记录 `parseCommand` 结果。当前主人私聊裸命令 42 个名称 × 3 个引擎。114 项由飞桥识别，12 项返回 `null`。分别检查三引擎的 `/approve`、`/deny`，Codex 和 Claude 的 `/mode`，Claude 的 `/fast`、`/goal` 与反重力的 `/goal`、`/compact`。带有效飞桥请求码的审批要另行核对，区分转交、原生执行与权限限制 |
| S05 | P1 | 文字、图片、文件和长答复分别经直连及 CLI 回退投递，含超限与不支持视觉的情况 | 原文、附件及卡片终态可核对，必要时明确提示降级，无静默丢图或重复回复 |
| S06 | P2 | 卡片已显示后让公式渲染或其中一个上传失败，接着发送普通消息 | 原文可读，未失败的内容顺序正确，新消息不阻塞，临时资源可回收 |

#### 多 Bot、并发和定时任务

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| S07 | P0 | 用不同测试身份在私聊、群聊与两个 Bot 同时发送独有标记 | 发起人、目标会话、回复和可见附件严格对应，未获授权的操作没有执行 |
| S08 | P1 | 两个 Bot 同时续接同一可共享会话，先后让持有者正常完成和异常退出 | 同一时间仅一方写入，另一方收到占用提示，释放后可续接且无重复操作 |
| S09 | P1 | 从 1 个 Bot 扩到 20 个，各投递 10 条带序号的短消息，再让一个 Bot 持续排队 | 用 200 个编号逐项对账，正常负载下无丢失、重复或串聊，其他 Bot 在预设时限内仍可完成 |
| S10 | P1 | A 聊天积压、B 聊天正常，依次测试停止单项、按聊天清队和全局清队 | 核对每个任务的终态和受影响范围，清除后新增的任务可执行 |
| S11 | P1 | 模拟定时任务到期后离线 6 小时和 6 小时加 1 秒，在领取后重启 | 窗口内未领取的任务补一次，超窗跳过，已领取的同一时刻不重发，每轮不超 `CRON_LIMITS.maxFiresPerTick` |
| S12 | P2 | 模拟睡眠唤醒、时区或夏令时切换，并发暂停及恢复任务 | 对照 L1.4 及本地日历核对下次触发时间，已暂停的任务不触发，同一计划时刻不重复 |

#### 网络、服务端和依赖变动

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| S13 | P1 | 分别在建卡前、流式输出中、终态回执前断开模拟连接再恢复 | 逐段记录断点、恢复或明确失败，未确认的写操作没有重复提交 |
| S14 | P1 | 模拟 DNS 失败、代理切换、飞书长连接重连并重送末条事件 | 恢复后监听进程数量回到基线，首条新消息可达，旧消息不重跑 |
| S15 | P1 | 模拟 429 带等待时间、短时 5xx 和持续超时 | 遵守等待时间与重试上限，停止有效，恢复后队列继续，不出现密集重试 |
| S16 | P1 | 模拟授权过期、权限不足、模型下线和空目录 | 区分重新授权、权限及模型问题，不无限重试，不擅自切换账号或降低推理档位 |
| S17 | P1 | 分别更换 L2.7 中一个 CLI 的相邻版本，模拟命令缺失、字段缺失与新增字段 | 已支持版本可启动并收发，不兼容项能定位到组件与版本，其他引擎可继续 |
| S18 | P2 | 令一个可选 MCP 超时、一个正常，再恢复故障项 | 健康结果按组件显示，正常工具仍可调用，恢复后能重新探测，无重复启动 |

#### 会话、渠道与配置

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| S19 | P1 | 三引擎分别在 B 未发言和已发言两种情况下做 A → B → A，携带可核对的目标与上下文 | 分别按原会话恢复和内容承接规则核对目标、消息顺序及绑定，未将其他渠道的内部标识带入请求 |
| S20 | P1 | 模拟新渠道探测失败、目录迟到及引擎不支持当前档位 | 失败后原配置仍可用，迟到数据不覆盖后选值，显示值与下一次实际请求一致 |
| S21 | P0 | 在两个账号间切换相同模型名，同时刷新模型目录与会话列表 | 各账号只看到其应有的能力和会话，工作目录、历史、缓存和权限选择保持独立 |
| S22 | P0 | 在隔离数据中预览删除，改变会话绑定或启动任务后再确认 | 过期预览不生效，运行中的会话及其余记录保持完整 |
| S23 | P1 | 同时从桌面和飞书修改设置，保持目标 Bot 忙碌；随后让它空闲并重启 | 明确记录最终有效配置，待重载条目只处理一次，重启后无旧值回写 |
| S24 | P2 | 切换渠道同时关闭配置窗口，在重开时模拟旧版 IPC 返回形状 | UI 显示实际落盘值，错误字段有诊断，空结果与读取失败能区分 |

#### 数据完整性与灾难恢复

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| S25 | P0 | 在临时文件写入中、替换前、替换后分别中断隔离进程 | 重启只读到完整旧值或新值，无截断和重复提交。以文件摘要、会话数和绑定对账 |
| S26 | P0 | 模拟磁盘写满、权限拒绝和短时文件占用 | 持久化失败有提示，旧文件不被覆盖，内存状态与可读文件一致，解除后可再次保存 |
| S27 | P0 | 分别提供截断 JSON、错误结构、仅含 BOM 的文件和可正确解析的带 BOM 文件 | 损坏数据留存且可诊断，留存失败不覆盖原件，合法配置可读，升级预检不得将损坏状态当空闲 |
| S28 | P0 | 模拟会话数据库写锁、迁移提交失败，重复启动两次 | 不强改占用会话，失败迁移能恢复旧数据，成功后再次迁移不改变记录 |
| S29 | P0 | 在隔离副本上分别演练兼容旧版回滚和旧版不支持新 schema | 兼容时配置、会话、加密存储可用且不重复执行旧任务。不兼容时停止降级，保留可恢复的数据与诊断 |
| S30 | P1 | 测试账号的系统安全存储暂时不可用，再恢复服务 | 明确提示暂不可用，不以空值覆盖原配置，不把敏感值写入验收日志，恢复后可继续 |

#### 升级、发布及检查脚本自身

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| S31 | P0 | 在隔离实例放入已知运行任务，另用错误根目录、空目录和缺失必要状态文件复查 | 正确目录能定位指定 Bot 且 `active > 0`。错误路径必须报错或被独立核对拦下。仅 L4 首次启动例外允许缺文件 |
| S32 | P0 | 模拟 PID 被复用、锁与入口不一致、进程查询失败，再换回真实匹配身份 | 不能核实的进程均未被停止，恢复后预检能识别正确实例 |
| S33 | P0 | 在两次空闲检查之间、最后检查后及收到退出请求时分别加入排队或后台任务。另模拟桌面自动恢复与脚本停机重叠 | 忙碌 Bot 不退出，未全部停止时安装调用为零。停机中恢复启动被拦截，取消后可以重新启动。旧运行版本缺进程内检查时单列风险 |
| S34 | P0 | 让一个任务持续超过等待期限，再重复提交相同升级请求 | 超时后明确取消，等待任务有唯一回执，未强停进程或创建第二次安装 |
| S35 | P0 | 用测试包模拟下载截断、校验和不一致、等待途中包被替换 | 各次均在停止 Bot 和安装前阻断，重取正确包后可通过校验 |
| S36 | P1 | 模拟安装器非零退出，再模拟安装成功而一个 Bot 无法重启 | 前者能恢复可用客户端，后者明确列出未恢复实例，重试不重启已恢复实例，未全部稳定前不得报成功 |
| S37 | P1 | 安装前后逐名比较自启、手动启动及原已停用的 Bot，加入一个短暂上线后退出的实例 | 目标名单与新进程逐一对应，连续稳定至少 60 秒，原停用实例保持停用，各引擎再按 L5.1 验收 |
| S38 | P1 | 默认更新本机并同步 GitHub，另验证仅改文档及用户明确指定其他设备两种情况 | 本机源码与 `origin/main` 一致。正式版按标签、包内提交及本机安装版本核对。后续纯文档提交单列。默认流程不得访问额外设备，仅对用户点名的设备单独验收 |
| S39 | P1 | 用隔离样例分别移除 IPC 对应端、必要的 `await`，再提供合规对照 | L4 第 1 步对异常样例指出对应问题并返回失败，对照通过。漏报须记录具体样例，不用扫描文件数证明检出率 |
| S40 | P1 | 让脚本遇到空测试集、错误工作目录、全跳过、缺报告、过期回执或 `partial` | 逐一拒绝成功结论。核对版本、起止时间和预期实例，任务已注册或安装器退出码为零均不能单独通过 |

#### 长期运行、组合故障与平台差异

| 编号 | 级别 | 复查动作 | 通过标准及证据 |
| --- | --- | --- | --- |
| S41 | P1 | 在相同 Bot 数和负载下，每 5 分钟采样一次，持续 24 小时，生命周期变更另测 7 天 | 保存时间序列、缺测区间、内存、句柄、进程数、磁盘增长及延迟分位数。对比相同空闲阶段，超过 L1.5 告警线或连续三轮空闲后仍累积须查明原因 |
| S42 | P2 | 对照监测 30 天低频使用与周期性附件高峰，包含缓存到期和日志轮转 | 核对保留策略及临时目录，日志与进程数回落，用户保留的附件单独计量。超过 L0.4 提醒线给出占用及处置建议 |
| S43 | P2 | 在当前与轮转日志分放窗内、窗外、跨年、未来时间的样本，另测无样本及坏队列 | 样本数和分位数与已知输入一致，坏队列不报零，缺数据不判性能合格 |
| S44 | P1 | 组合模拟重连、20 个 Bot 排队和渠道切换，恢复时重送最后一个事件 | 逐条核对身份、目标渠道和最终状态，重试有上限，无跨会话回复，恢复后新消息能完成 |
| S45 | P0 | 升级等待中遇到写盘失败，同时收到重载请求 | 状态不明时安装次数为零，原任务不被终止，解除故障后重新预检再决定 |
| S46 | P1 | 在 Windows、Linux 已支持的安装环境验证全新安装、覆盖升级和含空格的中文路径，macOS 按 L3 验证维护脚本 | 各平台分别记录包来源、版本、数据路径、启动与收发结果。无真机不把构建通过折算成安装通过 |
| S47 | P1 | 升级后分别在启动 1 分钟、15 分钟、24 小时核对在线名单、待重载、收发、错误率与资源曲线 | 与升级前同等负载的基线对比，异常可定位到版本及实例，按 L2.8 处置。观察期未满时列出待核时点 |

#### 如何复测检查脚本

- 先给检查器一个可数的正常样本，再给一个已知异常样本。例如三个 `runs` 值为 `{}`、`null`、`{}` 时活跃数应为 2。指定 Bot 正在执行这次检查时，它的活跃数不能是零。不能用同一个目录推导函数同时生成输入和预期值。
- 对照 L2.5 的错误路径案例，保存实际读到的实例数、有效任务文件数、活跃数及匹配的进程身份。读取失败、身份不符或样本异常时先停止后续操作。只读预检发现忙碌可以正常返回，调用方还需检查返回的 `active`。
- 演练用测试数据、替身进程和模拟安装器，记录预期与实际调用次数。不得在生产目录改写任务记录、会话库或正式安装包。静态扫描的反例只放在独立测试副本中。
- 复用现有测试。消息与队列看 `test/feishu-hardening.test.mjs`、`test/scheduler-and-commands.test.mjs`、`test/v01044-cron-jobs.test.mjs`，跨渠道看 `test/cross-provider-handoff.test.mjs`，持久化看 `test/runtime-hardening.test.mjs`、`test/corrupt-json-and-async-lock.test.mjs`，桌面恢复看 `apps/desktop/test/data-migrations.test.cjs`、`apps/desktop/test/update-policy.test.cjs` 和 `apps/desktop/test/updater.test.cjs`。

<a name="coverage-score"></a>

### L5.7 证据、覆盖率和复查

#### 先确定范围，再执行检查

1. 记录要验证的构建、提交、平台、CLI 版本、引擎、渠道、负载及观察期。按 L5.5 和 L5.6 逐个编号列明适用范围，在开始前写明排除依据。日常小修可只测受影响场景，但只能报告专项结果。完整覆盖率要保留未测项。
2. 每个编号只计一次。把各引擎、账号、渠道、设备和子项作为该编号的证据明细。任一适用子项失败则整组失败，未失败但缺证据则整组未验证，全部适用子项有证据才通过。所有子项均无适用对象时才能排除该组。缺设备、没有测试账号、等待观察期及时间不足都属于未验证。
3. L5.4 报告每行加编号。保留可追溯的测试名、脱敏日志位置、关键读数或截图，以及未测原因或失败复现步骤。以同一构建最近一次完整复测为准。更换构建后重新评估受影响项，不能直接继承旧版通过记录。
4. 每次出现现场故障，查找对应编号。能匹配却未检出的，记录是未执行、样本遗漏还是断言不足。无法匹配的追加编号和对照样例。每次发版补充新的修复项，旧编号不改名、不复用，不因失败而移出基线。

#### 如何判定达到目标

| 指标 | 计算 | 用途 |
| --- | --- | --- |
| 适用数 | 全部编号数 − 有依据的不适用数 | 等于通过、失败、未验证三者之和 |
| 执行覆盖率 | （通过数 ＋ 失败数）÷ 适用数 | 反映实际跑过多少，失败也算执行过 |
| 验证通过覆盖率 | 通过数 ÷ 适用数 | H、S 两表分别至少 95%，所有适用 P0/P1 必须通过 |
| 历史故障检出率 | 能正确报错的已知故障样例数 ÷ 事前登记的适用故障样例数 | 单独在隔离的旧版或可复现样例上验证，正常对照须通过。未复现或未测保留在分母，列明漏检编号 |

按原始整数比较，不能先四舍五入。分母为零时报告“无适用样本”，不能报 100%。例如 v0.10.69 范围全适用时，历史表至少 **74/77**，演练表至少 **45/47**，其中 **76 个 P0/P1** 全部通过。即使 123/124 通过，余下一项若是忙时误停 Bot，仍未达标。达到覆盖目标后仍按原有 P0–P3 规则处理缺陷。

#### 历史故障回放

1. 取最近 90 天的脱敏故障记录，按根因去重，先固定清单和时间窗口，再对照文档。记录现场次数和影响，防止罕见故障挤掉高频问题。无对应检查编号的故障也保留在分母中。
2. 对每个根因准备故障样例和正常对照。用当前检查流程回放。故障时正确报出对应问题、正常时不误报，才算检出。比如用错误目录模拟 H67-02 时，应因已知活跃 Bot 缺失而停止升级。换回正确目录，必须能区分忙碌和真实空闲。
3. **历史样本的目标检出率也为至少 95%，且 P0/P1 无漏检**。单列样本数、检出、漏检、未复现、正常对照误报和证据。另记事发前已有检查步骤的根因占比，事后新增的检查不能倒填为事前已覆盖。
4. 对后续新版本出现的独立故障，用事发前已冻结的规范再次计算，防止只对已知样例有效。没有完整记录、没有样本或未做回放时，检出率填“未验证”。不能用两张表的通过比例代替实际检出率。

#### 从四态明细计算两张表的结果

在仓库根目录用 PowerShell 5.1 运行下方函数。每个编号汇总成一行，`build` 填本次唯一构建标识，`detail` 写实际结果或原因，`evidence` 写可定位的脱敏证据或排除依据。可选 `level` 用于上调级别。函数只读文档和传入明细，证据真实性和历史故障检出率另行核实。以下 CSV 示例仅演示字段，正式记录使用真实的构建标识。

```csv
build,id,level,status,detail,evidence
example,H62-02,P1,未验证,缺少三引擎真机收发记录,
example,S47,P1,未验证,升级后观察期未满,
```

```powershell
function Measure-BridgeScenarioCoverage {
  param(
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Build,
    [object[]]$Rows = @()
  )
  $cases = [ordered]@{}
  $lines = Get-Content -LiteralPath 'docs/audit-and-upgrade-checklist.md' -Encoding UTF8 -ErrorAction Stop
  foreach ($line in $lines) {
    if ($line -cmatch '^\| (H\d+-\d+|S\d+) \| (P[0-3]) \|') {
      $key = $Matches[1]
      if ($cases.Contains($key)) { throw "Duplicate scenario: $key" }
      $cases[$key] = $Matches[2]
    } elseif ($line -match '^\s*\|\s*(H\d+-\d+|S\d+)\s*\|') {
      throw "Invalid scenario row: $($Matches[1])"
    }
  }
  # 防止整段表格被误删后分母缩小。新增编号可直接参与计分。
  $counts = @(15,3,2,7,3,5,17,2,15,8,8,4,2,2,6,5,5,4,4,4,2,1,1,8,17,6,9,4,4,4,6,12,5,11,4,0,3,0,0,0,0,2,4,2,2)
  $baseline = @(
    for ($i=0; $i -lt $counts.Count; $i++) {
      for ($j=1; $j -le $counts[$i]; $j++) { 'H{0}-{1:00}' -f (60+$i),$j }
    }
    foreach ($j in 1..47) { 'S{0:00}' -f $j }
  )
  foreach ($key in $baseline) {
    if (-not $cases.Contains($key)) { throw "Missing baseline scenario: $key" }
  }
  $results = @{}
  foreach ($row in $Rows) {
    $key = ([string]$row.id).Trim().ToUpperInvariant()
    if (-not $cases.Contains($key) -or $results.ContainsKey($key)) { throw "Unknown or duplicate ID: $key" }
    if ($row.build -cne $Build) { throw "Wrong build: $key" }
    if ($row.PSObject.Properties['level'] -and $row.level) {
      if ($row.level -cnotmatch '^P[0-3]$' -or $row.level -gt $cases[$key]) { throw "Invalid priority: $key" }
      $cases[$key] = $row.level
    }
    if ($row.status -notin '通过','失败','未验证','不适用') { throw "Invalid status: $key" }
    if ([string]::IsNullOrWhiteSpace($row.detail) -or
        ($row.status -ne '未验证' -and [string]::IsNullOrWhiteSpace($row.evidence))) {
      throw "Missing result or evidence: $key"
    }
    $results[$key] = $row.status
  }
  $items = foreach ($key in $cases.Keys) {
    $status = if ($results.ContainsKey($key)) { $results[$key] } else { '未验证' }
    [pscustomobject]@{ id=$key; level=$cases[$key]; status=$status }
  }
  $summary = foreach ($group in 'H','S','P0/P1','全部') {
    $all = @($items | Where-Object {
      $group -eq '全部' -or $_.id.StartsWith($group) -or
        ($group -eq 'P0/P1' -and $_.level -in 'P0','P1')
    })
    $use = @($all | Where-Object status -ne '不适用')
    $n = $use.Count
    $pass = @($use | Where-Object status -eq '通过').Count
    $fail = @($use | Where-Object status -eq '失败').Count
    $target = if ($group -eq 'P0/P1') { 100 } else { 95 }
    [pscustomobject]@{
      group=$group; applicable=$n; passed=$pass; failed=$fail
      unverified=$n-$pass-$fail; excluded=$all.Count-$n
      executedPct = $(if ($n) { [math]::Round(100.0*($pass+$fail)/$n,2) } else { $null })
      passedPct = $(if ($n) { [math]::Round(100.0*$pass/$n,2) } else { $null })
      meetsTarget=($n -gt 0 -and 100*$pass -ge $target*$n)
    }
  }
  [pscustomobject]@{
    build=$Build
    summary=$summary
    targetMet=(@($summary | Where-Object { -not $_.meetsTarget }).Count -eq 0)
    gaps=@($items | Where-Object { $_.status -in '失败','未验证' })
    excluded=@($items | Where-Object status -eq '不适用')
  }
}

# 空报告演示。正式复查时将下面两条注释行替换演示调用，并填入报告对应的构建标识。
$report = Measure-BridgeScenarioCoverage -Build 'example' -Rows @()
# $rows = Import-Csv -LiteralPath '.\audit-results.csv' -Encoding UTF8
# $report = Measure-BridgeScenarioCoverage -Build 'example' -Rows $rows
$report.summary | Format-Table -AutoSize
$report.targetMet
$report.gaps
$report.excluded
```

**校验计分工具**。空报告应将全部编号列为未验证。漏行不能减少分母，错版本、重复编号、无依据排除或降低优先级应报错。仅在范围完整、证据已复核且 `targetMet` 为真时才能报告两表达到目标。
