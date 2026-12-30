# 飞桥 FeiBridge

**飞桥** 是 Codex Feishu Bridge 的新名称。原有 Bot、账号、会话和工作区沿用原配置，Windows 旧版可直接升级。

飞桥把飞书 Bot 接到本机的 **Codex CLI、Claude Code CLI 和 Antigravity CLI**。桌面客户端管理运行环境、Bot、账号与渠道凭据、MCP、Skills 和应用更新。飞桥把消息、图片与文件送到你选的引擎和会话，把进度、工具调用、公式与最终交付物发回飞书。

**最高设计原则是对齐实际接入的原生 CLI。** 飞桥传递用户输入并展示结果，不替 Agent 决定如何解读附件。同一个按钮在不同引擎上能做什么，取决于该引擎的原生接口和当前授权。比如 Claude 的「临时插问」能解释已有测试输出，重新跑测试请用主会话。详见[能力来源与接入边界](docs/architecture.md#native-integration)和[七项维护原则](docs/audit-and-upgrade-checklist.md#core-principles)。

[三引擎原生能力与限制对照表](docs/native-capability-matrix.md)列出 42 个命令在三种引擎上的路由、同名操作差异及验证范围。主人私聊按已授权的原生能力传递。飞书送达、CLI 接受、上游收到和模型理解分别核对。

### [v0.10.104](apps/desktop/docs/release-0.10.104.md) · 单独设置反重力规划权限

反重力的「先做计划」默认保留原生审批。若希望规划时也能直接运行命令，在 Bot 配置中选择「完全执行并单独授权本人『先做计划』」，或在空闲时由主人私聊发送 `/mode always-proceed --include-plans`。**确认方案前就可能修改文件。** 发 `/mode` 核对，发 `/mode always-proceed --exclude-plans` 只撤销规划授权。原生额外审批需逐项答复。此版还补齐 agy 1.6.6 的附件原件地址与大小边界。

### [v0.10.103](apps/desktop/docs/release-0.10.103.md) · 升级后核对每个 Bot 的执行权限

在「Bot 中心」选择目标，点「批量完全执行」并核对列表。只改一个 Codex 时，在配置页分别选择沙箱和审批。列表显示最近主会话的权限回报，差异会出现在总览。系统页的「新建 Bot 时预选完全执行」默认关闭，可按需开启。已有 Bot 和待注册队列保留各自设置。详见[权限与安全边界](docs/configuration-and-security.md#bot-execution)。

本版同时修复 Windows 下多个进程回收失效共享会话锁时的冲突。0.10.102 是未发布的候选版，直接升级到 0.10.103 即可。

### [v0.10.101](apps/desktop/docs/release-0.10.101.md) · 主任务继续，插问另答

主任务在做研究路线图 HTML，你只想弄懂论文里的图。点「临时插问」，发图问“这是啥？”。从主会话新开分支时，飞桥把 **【临时插问｜主会话仅供参考】** 和你的原话分成两个输入块，随图一次提交。旧版只传问题和图片，模型有时会顺着主任务再做一份 HTML。

点「继续插问」问“右图呢？”，沿用有效分支时只交新增内容。要改主任务就用「补充要求」。Codex 和 Antigravity 仍可按原授权使用工具，明确要求另做文件时请指定不同文件名。两个对话可能操作同一目录。Claude 插问沿用无工具方式。

### v0.10.100 · 把另一个 Bot 的回答交给当前任务

例如，想让 Codex 核对 Antigravity 卡片里的延迟数据，先点「补充要求」或「临时插问」，再从飞书聊天框转发原卡。核对清单里的「转发卡片正文」和图片，最后发送「按 200 毫秒上限复核这张图」。同一个 Bot 的回答也可以这样转发。转发本身不会替你提交这张输入卡。

正文、表格、能识别的图表数据和内嵌图片作为资料交付。飞桥自己的步骤、用量、复制源码面板和操作按钮不随新版回答转交。只转发一段就只收到一段，正文提到的本地文件需要另发原件。未打开输入卡时，带正文的卡片按一条普通消息处理，纯图等待文字。详见[使用示例和验证范围](apps/desktop/docs/release-0.10.100.md)。

### 日常使用

可从 0.10.101 等旧版升级到 [v0.10.104](https://github.com/yuanzhejiang669-jpg/codex-feishu-bridge/releases/tag/v0.10.104)。桌面端内置 Node 24.24.0 和 Lark CLI 1.0.102。Codex、Claude Code、Antigravity 仍使用本机安装的 CLI，版本与权限见[能力对照表](docs/native-capability-matrix.md)。

普通对话发“比较这三张截图”，运行中点「追加要求」补图 D，飞桥只交新增的一张。想单独聊另一件事，点「临时插问」。在最新回答点「继续插问」，有效分支只接收这次的文字与新附件。Claude 的同一条有效分支聊到第 22 轮也不会因轮数重新交图。CLI 仍会按自身规则管理和重放上下文。

- **继续聊还是问最新进展**　点最新回答继续只交增量。回到已经追问过的旧回答时，可能另开分支，重交该卡保留的附件。需要的历史问答与本次原话分块提交。主任务中途有了新结果，另发 `/btw 现在进展如何`。当前会话记录无法继承时会有提示，飞桥不自动补入主对话文字。Claude 新开的插问可参考最近 20 组插问，`/btw clear` 可以清除这份记忆。
- **卡片更简洁**　正常回答默认隐藏模型、思考强度和服务等级的参数回执。设置出现差异时仍有提示，工具失败、原生审批和附件状态继续显示。

- **反重力权限**　在 Bot 配置的「工具授权模式」选「均完全执行」并保存，或在该 Bot 空闲时由主人私聊发送 `/mode always-proceed`。主会话、追加要求和本人私聊插问都能让原生工具直接执行命令、修改同一工作区的文件。旧版主进程授权保持原范围。发 `/mode` 查看，发 `/mode default` 恢复交互审批。

- **工具**　所有用户入口都遵循[原文交付与计划确认契约](docs/native-input-contract.md)。原生模式由 CLI 选择，不加桥写的角色或工具脚本。Codex 和反重力插问用原生分支。Claude 流式入口没有终端 `/btw` 浮层，飞桥以临时无工具进程适配。要读取只有地址的文件或新执行命令，请用普通会话。
- **计划**　发 `/plan 用这三张图准备汇报`，再点「调整方案」补一张图。计划直接进入当前会话。调整只发新要求和新图。`/plan full` 展示最新方案和按钮动作。点击「确认执行」只发送这四个字，原会话保有历史。取消后历史仍在。审批单独处理，批准 Claude 退出计划模式可能立即执行。详见[计划、权限与取消](docs/native-input-contract.md)。
- **论文**　同一个有效 PDF 交给这三版 CLI，Codex 拿到原件地址，Claude 收到 PDF 文档块，反重力按 ACP 声明及原件大小使用资源块或链接。没有桥侧转录、OCR、抽帧或提炼。新格式、渠道和用户配置请核对[实际能力矩阵](docs/native-capability-matrix.md)。
- **收不到结果**　若原生已返回而飞书未确认送达，先核对聊天。按提示用 `/status result` 或 `/btw result 请求码` 取回缓存，避免重新运行。重启、撤回、换会话、超过 30 分钟或已成功领取后可能无法取回。

参见[本地对照和验收](docs/native-regression-guide.md)及[版本说明](apps/desktop/docs/release-0.10.104.md)。本机是否升级以运行中客户端和 Bot 回报为准。

> 这是个人本机部署工具，不是云端托管服务。公开仓库只保存代码、示例配置、公开文档与脱敏示例截图；真实 API Key、飞书 Profile、运行日志、二维码、会话数据库与本机工作区内容不会提交。
>
> **🤖 如果你是 AI Agent（如 WorkBuddy / Cursor / Codex / Claude Code / Antigravity）被用户指派来部署本项目：**
> 请直接阅读并严格按 **[AI Agent 全流程部署指南（含三引擎各 10 Bot 批量部署 SOP）](docs/agent-deployment-guide.md)** 执行：
> 1. **直接从 GitHub Releases 下载最新桌面安装包**（不要 `git clone` 跑旧脚本或旧网页面板）；
> 2. **严禁手写 `managed-bots/*/bot.json` 或明文 API Key**；
> 3. **遇到飞书扫码与浏览器 OAuth 登录时必须暂停并引导用户本人操作**。

[渠道切换与恢复检查](docs/troubleshooting.md#桌面渠道与恢复名单)包含目录刷新、选择保留及移除全局渠道前的影响范围核对。

## 0.10.99 输入、交付与恢复

[修订与复验记录](docs/native-reliability-update.md)列出了从 0.10.96 到 0.10.99 的实际变化和适配边界。可先看[故障处理表](docs/troubleshooting.md)和[原生能力对照](docs/native-capability-matrix.md)。

- 粘贴含 `/stop` 的 JSON 示例会作为完整正文传递。附件先发三张，再发一张，再单发文字，桥分别只附上三张、一张、零张。原生 CLI 仍可沿用历史。
- 普通任务或目标任务的回复送达不明时，先检查原会话。出现取回提示后，在有效期内按提示发 `/status result`，已有回复可以取回。
- 反重力 1.6.6 按已复核的大小边界发送原件或文件链接。工具的实际审批由原生授权决定。插问卡合并相同失败原因，保留每条工具记录。
- 首次保存失败时保留原会话中的待发文件。卡片或本机统计出错不会自动重做已受理的任务。

## 推荐安装方式

从 [GitHub 最新正式版](https://github.com/yuanzhejiang669-jpg/codex-feishu-bridge/releases/latest) 下载匹配平台的安装包（内置 Node.js、`lark-cli` 与版本匹配的 Bridge 引擎，无需手动执行仓库部署脚本）：

- **Windows（x64）**：下载最新的 `Codex-Feishu-Bridge-Setup-<version>.exe` 并安装；支持在 **系统与诊断** 中检查、后台下载并在无活动任务时自动安装更新，升级后自动恢复原本在线的受管 Bot。
- **Ubuntu（x64）**：首次下载 `Codex-Feishu-Bridge-<version>-linux-amd64.deb` 并执行 `sudo apt install ./Codex-Feishu-Bridge-<version>-linux-amd64.deb`；后续可在 **系统与诊断** 内完成 SHA-256 校验并通过 PolicyKit 授权进行应用内更新。
- **macOS** 暂不支持应用内自动安装更新。v0.10.85 面向 Windows 与 Linux，未提供 macOS 安装包。

安装后快速上手：

1. 打开 **飞桥**，在 **总览** 确认三引擎 CLI 运行时（Codex / Claude Code / Antigravity）及 MCP 工具链状态。
2. 在 **渠道与账号** 按引擎配置官方登录或第三方 Provider（所有第三方渠道在保存前执行真实模型目录与连通性验证，密钥存入系统安全凭据库）。
3. 点击右上角 **+ 新建 Bot**，选择执行引擎，单个扫码创建或切换到 **批量空间工厂 (1-16)** 批量生成受管 Bot 队列（新注册 Bot 自动启用加密飞书直连加速）；也可在 **Bot 中心** 接管已有旧脚本部署的 Bot，或在详情抽屉 **配置与授权 -> 飞书直连加速** 一键开启直连提速。
4. 在 **工具与技能** 查看跨引擎 MCP 统一健康矩阵、运行无副作用探针、管理 **Android 手机无线 ADB 控制**，并将 Codex 的 MCP / Skills 选择性迁移到 Claude Code 与 Antigravity 共享工具库。
5. 在 **系统与诊断** 配置开机自启、关闭到托盘、托盘释放界面省内存开关（默认关闭）、安全缓存扫描与清理、三引擎统一**空闲无进展自动中止**时长与跨 Bot 主用户飞书 Union ID 归属边界。

## 客户端预览

> 以下全部界面截图均由隔离示例环境无头生成，仅包含示例名称、示例邮箱与示例路径，不含任何真实凭据或本机个人信息。

**总览**：集中展示受管 Bot 在线数、活动任务、已保存主进程完全授权的数量及回报差异、MCP 健康计数，以及 Codex / Claude Code / Antigravity 三引擎实时状态卡片。

![桌面客户端总览](docs/assets/desktop/overview.png)

**Bot 中心**：按引擎与运行状态筛选全部受管 Bot，支持单个或批量启停、接管现有 Bot、查看详情抽屉及对空闲 Bot 执行安全滚动重启。

![Bot 中心](docs/assets/desktop/bots.png)

**渠道与账号**：按引擎分标签管理 OpenAI 官方多账号池、本机协议转换代理（Chat Completions -> Responses）、Codex 隔离配置空间、Claude Code 渠道与 OAuth 账号、Antigravity 官方登录快照与原生 Gemini API 渠道。

![渠道与账号](docs/assets/desktop/providers.png)

**工具与技能**：展示跨引擎 MCP 统一健康矩阵与实时无副作用探针，支持直接编辑 Codex / Claude / Antigravity 工具库、一键迁移 MCP 与 Skills，以及通过 **Android 手机控制** 面板完成无线 ADB 配对与三引擎一键接入。

![工具与技能](docs/assets/desktop/capabilities.png)

**统一创建向导与批量空间工厂**：通过顶部 **+ 新建 Bot** 统一创建三引擎受管 Bot，或在 **批量空间工厂 (1-16)** 编排可恢复的批量扫码注册队列（队列文件不保存任何密钥）。

![创建受管 Bot 与批量空间工厂](docs/assets/desktop/workspaces.png)

**系统与诊断**：集中管理客户端版本、应用内更新、安全凭据后端、开机后台启动、托盘驻留（含可选托盘 3 分钟释放界面省内存开关）、安全缓存清理、三引擎统一空闲无进展中止阈值（源码默认关闭，保留显式设置）与主用户 Union ID 归属边界。

![系统与诊断](docs/assets/desktop/system.png)

**飞书运行卡片**：实时展示任务状态、工具调用折叠明细、长任务静默提示与最终排版结果。

![飞书运行卡片](docs/assets/readme/feishu-run-card.png)

## 核心能力

- **三引擎接入**　Codex App Server、Claude 双向 stream-json 和 Antigravity ACP 共享飞书接入、展示及会话核验。启用且已配置时，Claude 和反重力可使用当前对话的 `feishu_bridge` 文件工具。Codex 使用已有的原生工具。所有引擎的差异导出另有回传入口。
- **多 Bot 与批量空间工厂**：每个 Bot 拥有独立飞书应用身份、workspace、运行目录与日志；支持 `1-16` 批量空间工厂队列创建、垂类 Codex 隔离空间共享，以及避开在途任务的安全滚动重启。
- **跨 Bot 共享私聊会话与主用户归属**：未绑定的聊天首次发言会创建独立会话，已绑定的聊天在重启后继续原会话。可从 `/list` 查看同引擎的可访问历史，按 `/switch` 或 `/resume` 加序号或 ID 主动续接（通过跨进程会话租约防并发冲突），并支持以飞书 Union ID（`on_*`）统一声明跨 Bot 主用户私聊归属边界。
- **多引擎官方账号与第三方渠道**：
  - **Codex**：支持 OpenAI 官方多账号池、第三方 Responses API，以及通过内置 `mimo2codex` 本机回环协议代理接入 Chat Completions 接口。
  - **Claude Code**：支持官方登录 / OAuth 账号与兼容 Anthropic Messages API 的第三方渠道，并支持 `/model list`、`/model test` 与无感更换密钥（空闲自动滚动生效）。
  - **Antigravity**：支持共享本机官方登录（Windows 支持加密官方账号快照手动切换）与原生 Gemini API 渠道。
  - 所有第三方密钥均由操作系统安全存储加密（Windows DPAPI / macOS Keychain / Linux Secret Service，拒绝明文回退）。
- **响应与展示速度**。飞桥通过首卡直发、按钮直派、跳过冗余 `mget`、缓存模型目录和复用 HTTPS 连接减少等待。Bot 的 `App Secret` 由系统安全存储加密保存到 `lark-secret.bin`，启动注入后从子进程环境清除。无直连密钥时使用 `lark-cli`。三种引擎均支持每个 Bot 保留一个热会话，空闲保活 30 分钟。实际体验按[八个环节](docs/audit-and-upgrade-checklist.md#latency-checks)分别测量，包括模型输出后到手机显示正文的时间。
- **控制卡片**　按当前渠道展示模型与思考强度。执行步骤区分成功、失败、取消和尚未确认。卡片会折叠和分页，详情受平台容量限制，不展示隐藏推理和未脱敏的参数。
- **跨引擎工具链治理、桌面 T0 与 Android 无线控制**：内置跨引擎 MCP 统一健康矩阵与无副作用探针；包含 MIT 自研 `codex_android_control`（16 个 T0 工具、严格支付/密码护栏、无线 ADB 配对与持久 `5555`/Tailscale 自动重连）及 T0 级 `codex_desktop_control`（UIA + OCR + SoM 融合）；为每个受管 Bot 自动隔离 `cloakbrowser` 的 `PLAYWRIGHT_MCP_USER_DATA_DIR`；已登录浏览器通过 `codex_browser_control`（Edge 扩展桥 `:18795`）协同；Windows 端内置 Windows Store `OpenAI.Codex` 的 `node_repl` 启动自愈。
- **长任务**　源码默认不加总时限和无进展时限。保留已有设置。Claude 在连续等待上游 3 分钟后显示提示。进程空闲保活与正在执行的任务分开管理。
- **体验与安全护栏**：支持飞书卡片与引擎启动并行、运行中 `/steer` 补充指令、`/cron` 定时任务、LaTeX/KaTeX 混合公式渲染、重启后旧消息宽限窗口过滤，以及两步快照确认删除（`/delete` -> `/confirm delete`）。

## 工作方式

```text
飞书用户（私聊 / 群聊 / 卡片按钮 / 图片与文件附件）
  -> 飞书开放平台 Bot（lark-cli 长连接事件监听 + 可选 HTTPS Keep-Alive 直连发卡/回写）
  -> Codex Feishu Bridge 引擎（队列 / 租约 / Card 2.0 交互卡片 / 审批 / 定时任务 / feishu_bridge MCP）
  -> 本机 CLI 进程（仅列关键参数）
       ├─ Codex CLI        : codex app-server --listen stdio://
       ├─ Claude Code CLI  : claude -p --input-format stream-json --output-format stream-json --verbose
       └─ Antigravity CLI  : agy acp --process-per-session
  -> 本机工作空间 / 会话库 / 共享 MCP 与 Skills
  -> Bridge 实时回写飞书进度卡片、文本与授权文件附件
```

每个受管 Bot 以独立进程运行，由桌面客户端的 `supervisor` 统一采用无黑窗直接拉起并管理全生命周期：冷启动时以受控并发快速恢复已开启自启的 Bot；点击窗口关闭最小化到托盘；右键托盘选择 **退出客户端** 会检测活动任务并保护确认后再干净退出全部受管 Bot（同时保留 **仅退出界面** 选项供按需后台常驻），并支持登录自启、限频崩溃恢复与应用内更新保护。

## 飞书侧常用命令

**[v0.10.99 插问、原件与可靠交付](apps/desktop/docs/release-0.10.99.md)**　新问题与历史问答分开传递。预检失败保留有效附件，送达不明时可按提示取回原回答。

**[v0.10.96 反重力均完全执行](apps/desktop/docs/release-0.10.96.md)**　一次明确选择覆盖本人私聊插问和续问。原生仍要求批准时，按请求码尾号核对回执。

**[v0.10.95 插问续接与并发修复](apps/desktop/docs/release-0.10.95.md)**　Claude 延续文字和附件分支，反重力仅在同一来源创建分支时协调访问。此版包含 0.10.91–0.10.93 在本机验证过的输入、计划、审批和交付改动。

**[v0.10.90 模型选择和插问审批](apps/desktop/docs/release-0.10.90.md)**　反重力选择模型前遇到空列表，可以在原会话中恢复一次。主人私聊能按插问编号处理额外工具授权。卡片分别显示已完成、失败和未确认的步骤。Codex 会等待原生重试并沿用沙箱设置。

**[v0.10.89 附件原件与原生引用](apps/desktop/docs/release-0.10.89.md)**　普通对话、补充要求、计划和插问都按当前 CLI 的能力提交文件。飞桥不再把 PDF、Office、文本或代码正文拼进提示词。看看[同一份论文在三个 CLI 中怎样传递](docs/native-capability-matrix.md#attachment-evidence)。

**[v0.10.88 继续插问与工具步骤](apps/desktop/docs/release-0.10.88.md)**　点最新一条「继续插问」，原生会话可续接时只提交新增资料。先发三张、再补一张、再发文字，新增图片依次为 3、1、0 张。调用工具时可展开步骤查看进展。另开分支时请核对附件清单。

**[v0.10.87 附件按原生能力传递](apps/desktop/docs/release-0.10.87.md)**。支持音频的 Codex 模型可直接接收录音，Claude Code 可原生引用文本和代码，Antigravity 根据本次能力接收更多图像和音视频。卡片标明输入方式。只提供路径时，工具能否打开文件取决于当前权限。见[附件对照和样本](docs/native-capability-matrix.md#attachment-evidence)。

**[v0.10.86 并行插问与原生能力核对](apps/desktop/docs/release-0.10.86.md)**。同一主人私聊可连续发多条 `/btw` 或 `/side`，分别取消、追问和选取附件。引擎空闲超时由桌面配置决定。每条请求独立消耗额度。 已核验的私聊文件可按协议直传，Claude Code 支持 PDF，Antigravity 按能力附带 PDF、音频和 MP4。

**[v0.10.85 批量附件等待输入，混发一次提交](apps/desktop/docs/release-0.10.85.md)**。先发多张图或多份文件，飞桥会在普通聊天或当前输入卡列出附件并等你提问。图片和文字放在同一条消息里时，不用换行，整批资料会与之前的选择一起提交。空白表单保留选择。独立请求优先把结果写回原等待卡。见[附件选择和会话边界](docs/configuration-and-security.md#附件选择和会话边界v01084)。

**[v0.10.84 目标附件、私聊原文与分支保护](apps/desktop/docs/release-0.10.84.md)**。Codex 分支依赖父会话时，飞桥会阻止删除源记录。三引擎主人私聊保留正文、首尾空白、缩进、@ 和技术配置示例。飞书表单最多 1000 字，长文请用底部聊天框。原生目标受限、模型拒绝或飞书投递失败时，按[回执说明](docs/configuration-and-security.md#输入长度与送达状态)核对实际状态。工具审批、群聊和跨 Bot 隔离仍生效。

**[v0.10.83 持续目标实时进度、独立请求诊断与 Antigravity 规划修复](apps/desktop/docs/release-0.10.83.md)**。Codex `/goal` 接入持续实时刷卡与心跳更新，不再因旧快照提前脱离；独立请求失败给出明确分类与诊断编号，Codex 与 Claude `/recap` 对齐原生；Antigravity `/plan` 放行安全只读查阅并修复误杀；同时增加长任务卡片 `300308` 指数退避与主事件消费者远程总线冲突重试。

**[v0.10.82 清单刚出现就能操作](apps/desktop/docs/release-0.10.82.md)**。如果你点「移除」时飞桥还在等清单的发送回执，飞桥会短暂等待，核对原卡后再处理。收到未移除提示时先核对清单再发文字。插问刚返回就点「继续插问」，也会给上一次回复留出确认时间。

**[v0.10.81 加快卡片更新](apps/desktop/docs/release-0.10.81.md)**。附件清单、临时插问和计划结果优先使用已配置的 Bot 直连通道。未配置直连的 Bot 继续使用 Lark CLI。先发文件再开输入卡，部分失败的提示会保留。多条消息合并接收时会标明整批移除的范围。

**[v0.10.80 移除后立即重试](apps/desktop/docs/release-0.10.80.md)**。如果卡片提示资料不完整、输入仍保留，移除失败项后可立即重新提交。取消后可用同一按钮重新打开，也可以快速前后翻页。收到同一条事件多次只处理一次。

- **[v0.10.79 先核对附件再提交](apps/desktop/docs/release-0.10.79.md)**。在主人私聊单独发送四份 PDF，点其中一份旁的「移除」，再发“比较剩余三年”。要重看普通聊天的暂存附件，发 `/queue files`。点「移除全部」只取消本批选用，飞书原消息和源文件保留。图文一起发送会直接提交。

**[v0.10.78 插问进度和慢操作提示](apps/desktop/docs/release-0.10.78.md)**。在私聊点「临时插问」，卡片显示独立计时和引擎最近报告的阶段。要改变原任务，用 `/steer 你的要求`，也可点「补充要求」，从聊天框发图或文件，再点「追加要求」。

**[v0.10.77 附件清单与原生审查](apps/desktop/docs/release-0.10.77.md)**。点「先做计划」，在聊天框发文件，按清单核对并移除不需要的资料。填好原卡片文字再点「生成计划」，或直接在聊天框发一次要求。计划待确认时会列出选中的附件。Codex 代码审查优先使用原生接口。

在主用户私聊点「先做计划」，看到「等待输入」后直接在飞书底部发送“把论文做成六页答辩汇报”。可改方案，核对后再点「确认执行」。同样可以用聊天框提交补充要求、临时插问和持续目标。每次只接收一条文字。卡片短表单继续可用。新会话根据开头的需求在本地取名，使用 `/rename` 可固定标题。

有附件时，可先发图或文件再开卡，或在「等待输入」后分批发文件，再发需求。「持续执行」会先列出目标和所选附件。直接 `/goal` 可带上之前暂存或图文混发的附件。继续插问会分列上次选择与本轮新增数量。提交后看「附件方式」，仅有路径时需要引擎调用可用的工具读取。详见[附件使用与限制](docs/configuration-and-security.md#附件选择和会话边界v01084)。

临时插问可与主任务、其他插问及回顾并行。聊天框只接收一张等待输入卡的资料，已提交的请求各自运行。Codex 和反重力按已有权限查阅资料和使用工具，Claude 插问只使用已有内容和本次提供的资料。按钮不会更改当前会话的权限。详见 [v0.10.76 三引擎对照表与示例](apps/desktop/docs/release-0.10.76.md)。

任务运行时有排队消息才显示第二排按钮。点「查看队列」可移除一条，点「只清队列」会保留运行中的任务。确认前若队列变化，请重新查看。详见 [v0.10.75 操作示例](apps/desktop/docs/release-0.10.75.md)。

```text
# 会话管理（同引擎受管 Bot 支持跨 Bot 共享列表与续接）
/help
/status  /now  /how  /context
/list    /sessions
/switch <序号|ID>
/new     /reset
/rename <新标题>
/delete <序号|范围>        # 预览所选会话和关联的历史线程
/delete residue            # 在主用户私聊中预览旧版本已删除会话的缓存
/delete empty-cache        # 主用户私聊预览闲置空会话（Codex）、空目录（Claude）或空摘要（反重力）
/confirm delete <序号>     # 二次确认后执行安全清理

# 运行与队列控制
/steer <补充说明>          # 对正在运行的任务补充要求
/btw <问题>                # 独立插问，不排在当前任务后面
/side <问题>               # 同 /btw
/btw cancel                # 一条运行时停止它，多条时仅列出可取消的编号
/btw cancel <编号>          # 只停止指定插问，也可在对应进度卡上点取消
/btw clear                 # 清除当前会话的飞桥临时插问记忆
/plan <任务>               # 在原会话请求一次原生计划模式
/plan adjust <修改意见>    # 原会话只收新要求和新增附件，旧确认失效
/plan full                 # 查看最新方案、附件和确认动作
/plan cancel               # 请求停止规划或放弃确认，保留已提交的历史
/goal <完成条件>           # 使用当前引擎的原生持续执行，可能消耗额外额度
/recap                     # 基于近期聊天回顾进度
/fork [标题]               # 创建独立会话分支，工作区仍然共享
/resume [序号或 ID]        # 打开列表或切回已有会话
/diff                      # 查看本会话最近一次可用的代码变更
/diff git                  # 显式核对当前 Git 仓库相对 HEAD 的已跟踪变化
/review                    # 请当前引擎只读审查最近的变更片段
/usage                     # 查看上下文和可核实的渠道额度
/actions                   # 更多操作面板
/stop    /stop queue  /stop all  /stopall
/queue   /clearqueue  /clearqueueall
/compact [focus]           # 触发原生上下文压缩

# 渠道、模型、定时任务与权限（/model 与 /provider 返回可点击交互卡片）
/provider [list | <id> [effort] | save [id] [effort] | clear]
/model [list | refresh | capability | test <id> | <id> [effort] | save [id] [effort] | clear]
/effort <当前模型公布的档位|clear>
/cron list | add <时间> <提示词> | remove <ID>
/approve <请求码>          # 原生请求的一次授权。文字问题按提示在请求码后附回答
/deny <请求码>
/status result [请求码]     # 查找或领取未确认送达的原有结果
/btw result <请求码>       # 单独领取插问回复
/<skill-name> [参数]       # 触发原生 Skill / 引擎内置斜杠命令
```

- `/delete` 只在允许的当前配置目录或受管会话归属范围内操作，不会删除工作区源代码、渠道密钥或飞书历史聊天记录。
- `/model list` 优先读取短期内存缓存以实现秒开，`/model refresh` 强制重新探测当前渠道或已选中官方账号的实时模型目录；查询失败时直接报错而不静默回退旧缓存。
- 各引擎命令细节差异见 [Claude / Codex 命令对齐](docs/claude-command-parity.md) 与 [Antigravity 使用说明](docs/antigravity.md)。

## 源码开发与旧脚本兼容模式

普通安装用户不需要运行源码脚本或旧网页控制面板。仓库根目录脚本与本地网页控制面板保留给源码开发、自动化验证或维护历史脚本部署使用。

源码环境要求：Node.js 20+、至少安装一个目标引擎 CLI（Codex / Claude Code / Antigravity），以及可运行的 `lark-cli`（桌面端打包已内置）。

```powershell
# 根目录引擎测试与检查
npm install
npm run check

# 桌面端检查、暂存引擎与打包
npm --prefix apps/desktop install
npm --prefix apps/desktop run check
npm --prefix apps/desktop run stage:engine

# 仅在维护旧脚本部署时启动旧网页控制面板（默认 http://127.0.0.1:8320/）
npm run panel
```

## 配置与安全边界

公开仓库中的 `bridge.instances.json` 仅为示例模板。桌面客户端使用独立的版本化本机数据目录与系统安全凭据库，绝不将真实密钥写入仓库或明文 JSON。

以下内容**严禁提交**到公开仓库：

- `.env`、API Key、OAuth Token、飞书 App Secret、Cookie 与浏览器控制 Token
- `.lark-cli/`、`.codex/`、真实 `config.toml`、`claude-providers.json` 及加密凭据目录
- `bridge.instances.local.json`、运行态 PID、日志、授权二维码与授权网页
- 会话数据库、rollout 聊天记录、附件缓存与真实工作区文件

详细规范见 [配置与安全边界](docs/configuration-and-security.md)。

## 文档导航

### 用户与部署文档（推荐阅读）

- [核对三种模式、原生协议、发布前测试和限制来源](docs/native-regression-guide.md)

- **[AI Agent 与新机全流程部署指南（三引擎批量部署 SOP）](docs/agent-deployment-guide.md)**
- **[分层全量检查与版本升级核对规范（L0–L5）](docs/audit-and-upgrade-checklist.md)**
- [桌面客户端与高级控制](docs/control-panel.md)
- [工作空间与批量 Bot 工厂](docs/workspace-factory.md)
- [架构说明](docs/architecture.md)
- [配置与安全边界](docs/configuration-and-security.md)
- [故障排查](docs/troubleshooting.md)
- [Codex + Claude Code 双引擎说明](apps/desktop/docs/dual-engine.md)
- [Claude / Codex 命令对齐](docs/claude-command-parity.md)
- [Claude 跨 Bot 共享会话](docs/claude-shared-sessions.md)
- [Antigravity Feishu Bots 说明](docs/antigravity.md)
- **[v0.10.104 更新说明（规划授权、反重力 1.6.6 附件）](apps/desktop/docs/release-0.10.104.md)**
- **[v0.10.103 更新说明（执行权限、创建预选与升级核验）](apps/desktop/docs/release-0.10.103.md)**
- **[v0.10.101 更新说明（插问上下文、工具与 CLI 兼容）](apps/desktop/docs/release-0.10.101.md)**
- **[v0.10.100 更新说明（跨 Bot 转发、图文与输入归属）](apps/desktop/docs/release-0.10.100.md)**
- **[v0.10.99 更新说明（原生输入、附件和结果恢复）](apps/desktop/docs/release-0.10.99.md)**
- **[v0.10.96 更新说明（反重力工具授权与审批回执）](apps/desktop/docs/release-0.10.96.md)**

- **[v0.10.95 更新说明（插问续接、并发和回执）](apps/desktop/docs/release-0.10.95.md)**
- **[v0.10.90 更新说明（模型、权限和工具结果）](apps/desktop/docs/release-0.10.90.md)**
- **[v0.10.89 更新说明（原件、引用和路径）](apps/desktop/docs/release-0.10.89.md)**
- **[v0.10.88 更新说明（插问续接与工具步骤）](apps/desktop/docs/release-0.10.88.md)**
- **[v0.10.87 更新说明（原生附件与回执）](apps/desktop/docs/release-0.10.87.md)**
- **[v0.10.86 更新说明（并行插问、原生能力与附件边界）](apps/desktop/docs/release-0.10.86.md)**
- **[v0.10.85 更新说明（批量附件、图文混发与等待卡）](apps/desktop/docs/release-0.10.85.md)**
- **[v0.10.84 更新说明（目标附件、私聊原文与分支保护）](apps/desktop/docs/release-0.10.84.md)**
- **[v0.10.83 更新说明（持续目标实时进度、独立请求诊断与 Antigravity 规划修复）](apps/desktop/docs/release-0.10.83.md)**
- **[v0.10.82 更新说明（移除附件与继续插问的快速点击）](apps/desktop/docs/release-0.10.82.md)**
- **[v0.10.81 更新说明（加快附件、进度和结果卡片更新）](apps/desktop/docs/release-0.10.81.md)**
- **[v0.10.80 更新说明（修正附件后快速重试与翻页）](apps/desktop/docs/release-0.10.80.md)**
- **[v0.10.79 更新说明（普通附件清单、连续插问与会话隔离）](apps/desktop/docs/release-0.10.79.md)**
- **[v0.10.78 更新说明（插问进度、慢操作提示与首次会话修复）](apps/desktop/docs/release-0.10.78.md)**
- **[v0.10.77 更新说明（附件清单、移除资料与 Codex 原生审查）](apps/desktop/docs/release-0.10.77.md)**
- [v0.10.76 更新说明（按引擎插问、计划附件与回复速度）](apps/desktop/docs/release-0.10.76.md)
- **[v0.10.75 更新说明（聊天框输入、逐条移除排队消息、本地取名与首段正文优先）](apps/desktop/docs/release-0.10.75.md)**
- **[v0.10.74 更新说明（三引擎先规划、临时插问、分支与代码变化）](apps/desktop/docs/release-0.10.74.md)**
- [v0.10.73 更新说明（飞桥新图标与三引擎空缓存清理）](apps/desktop/docs/release-0.10.73.md)
- **[v0.10.72 更新说明（换渠道后自动归档、桌面索引与空缓存核对）](apps/desktop/docs/release-0.10.72.md)**
- **[v0.10.71 更新说明（写盘失败保护、重载队列和纯数字会话 ID）](apps/desktop/docs/release-0.10.71.md)**
- **[v0.10.70 更新说明（跨渠道会话删除、历史缓存和侧栏标题）](apps/desktop/docs/release-0.10.70.md)**
- **[v0.10.69 更新说明（账号切换、图文重试、三引擎会话状态与 Windows 独立启动）](apps/desktop/docs/release-0.10.69.md)**
- [v0.10.68 更新说明（升级与退出保护、附件重试、定时任务和分段测速）](apps/desktop/docs/release-0.10.68.md)
- [v0.10.67 更新说明（Antigravity 中断会话恢复与 Windows 升级任务保护）](apps/desktop/docs/release-0.10.67.md)
- [v0.10.66 更新说明（全链路速度优化 Phase 1+2：Codex 切回免冷启、附件去冗余 mget、按钮直派、Antigravity/Claude 增量缓存与无阻塞回退、公式渲染提速 5–10×、20 Bot 启动去 20× WMI 与桌面端全并行探针/升级恢复）](apps/desktop/docs/release-0.10.66.md)
- [v0.10.65 更新说明（悬浮卡片渠道/模型/思考强度切换全链路提速 10–30×、零 MCP 短命探针、统一 5 分钟目录缓存、切后异步预热热池与 Claude 并行拉取）](apps/desktop/docs/release-0.10.65.md)
- [v0.10.64 更新说明（修复 Codex 热会话 `/compact` 写锁冲突 `already has an active writer`、卡片「压缩」按钮防误锁与 L1/L4/L5 热池检查红线）](apps/desktop/docs/release-0.10.64.md)
- [v0.10.63 更新说明（全仓 167 文件二轮深审 5 P2 + 3 P3 收官清零与 L0–L4 审计规范）](apps/desktop/docs/release-0.10.63.md)
- [v0.10.62 更新说明（飞书无后缀图片魔数识别补扩展名与三引擎视觉原生直传）](apps/desktop/docs/release-0.10.62.md)
- **[v0.10.61 更新说明（Antigravity 30 分钟热保活平滑降级、Codex 手机端 persistent 完整展示与上游中转异常识别）](apps/desktop/docs/release-0.10.61.md)**
- **[v0.10.60 更新说明（飞书 Card 2.0 排版/直连/按钮自愈、快捷面板修复与 Codex 模型/ultra 闭环）](apps/desktop/docs/release-0.10.60.md)**
- [v0.10.59 更新说明（桌面底盘加固、多 Bot 批量操作、手机快捷防误触与工具链全面修复）](apps/desktop/docs/release-0.10.59.md)
- [v0.10.50 – v0.10.58 更新说明（飞书直连加速、统一交互卡片、Android 无线控制、待重载闭环与卡片降噪）](apps/desktop/docs/release-0.10.58.md)
- [v0.10.49 运行卡片「清空重置」替换为「渠道列表」说明](apps/desktop/docs/release-0.10.49.md)
- [v0.10.48 移动端运行卡片按钮 3 列等宽防截断修复说明](apps/desktop/docs/release-0.10.48.md)
- [v0.10.47 卡片两排直达按钮与全覆盖会话切换下拉框说明](apps/desktop/docs/release-0.10.47.md)
- [v0.10.46 分层交互卡片、高频快捷面板与一键切换/删除确认说明](apps/desktop/docs/release-0.10.46.md)
- [v0.10.45 桌面端可视化交互能力开关与三引擎 /help 对齐说明](apps/desktop/docs/release-0.10.45.md)
- [v0.10.44 定时任务、运行卡片按钮、文档评论 @ 机器人与机器人菜单说明](apps/desktop/docs/release-0.10.44.md)
- [v0.10.43 修复 Antigravity 热会话 30 秒误杀说明](apps/desktop/docs/release-0.10.43.md)
- [v0.10.42 飞书视频/语音支持与批量附件静默暂存说明](apps/desktop/docs/release-0.10.42.md)
- [v0.10.41 轻量收敛与完整退出说明](apps/desktop/docs/release-0.10.41.md)

### 源码维护与历史兼容（新部署无需阅读）

- [桌面端开发与打包说明](apps/desktop/README.md)
- [个人环境迁移（仅历史旧脚本拓扑参考）](docs/personal-environment-migration.md)
- `docs/*-plan.md`、`docs/*-execution.md` 及 `apps/desktop/docs/execution-log.md` 为历史版本开发记录，部署客户端时无需阅读。

## 许可证

MIT License。详见 [LICENSE](LICENSE)。
