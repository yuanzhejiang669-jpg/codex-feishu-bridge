# 飞桥与原生引擎的能力对照

本页以 0.10.104 为当前版本。见[规划授权与附件传输](../apps/desktop/docs/release-0.10.104.md)。2026-12-30 北京时间在 Windows 核对 Codex CLI 0.180.0、Claude Code 2.1.358、Antigravity CLI 1.6.6。见[主任务运行时插问](../apps/desktop/docs/release-0.10.101.md)和[转发回答核验](../apps/desktop/docs/release-0.10.100.md)。2026-12-26 的对照使用 Codex 0.179.0、Claude Code 2.1.355 和 agy 1.6.4，12 月 23 至 25 日的历史记录使用 agy 1.6.3。适用范围为已验证主人私聊。下述“实测”若无特别标记，指本机真实 CLI 连接本地模拟服务，身份、模型、上传和回复均为试验数据。云端未逐项验证。与旧发布说明冲突时按所用版本分别核对。

**最高原则**是保留实际原生入口的能力与限制，完整传入用户正文，尊重用户设置和原生授权。桥只做接入、核验、路由、传输、展示和可靠交付。任何额外适配必须说明来源、风险、替代方案和复验方式。批准操作、数据保护、会话归属和单写者边界始终有效。

**反重力 1.6.6 规划对照**　在已核验的本人私聊，`always-proceed` 和 `owner-dialogs` 默认不扩展到规划。单独选择 `ownerPlanExecution=true` 后，规划保留 ACP 的 `plan`，同时使用独立进程的完全执行参数。两条仅打印标记的命令均有输出且零次原生审批。对照组的首条命令需要一次审批。旧设置、自动任务、预览及其他身份不获得新增授权。原生额外审批单独处理。下文早期版本的对照按原日期保留。

## 六层证据

| 层 | 确认方法 | 能得出的结论 |
| --- | --- | --- |
| 模型 | 核对指定模型、版本、账户及实际输入输出 | 只能验证已测试的内容和任务。正确返回测试标记无法证明理解整份文件 |
| 提供商 API | 对照所选端点当前契约和请求回执 | API 能力不自动转移到 CLI。模拟服务证据只到请求边界 |
| CLI 与 Agent | `--version`、`--help`、同版本源码及隔离运行 | 区分终端交互、无界面运行、目录、工具、权限、会话重放 |
| 接入协议 | Codex schema、Claude 初始化与控制流、ACP 初始化和会话选项 | 从该入口实际提供的字段选路，不从产品名推断 |
| 飞桥 | 对照入站事件、原生写入、匹配回执、卡片与文件发送回执 | 记录新增输入、已有上下文、地址、单次授权、拒绝、未知和终态 |
| 飞书 | 官方事件和资源接口、机器人消息回执与回读、设备验收 | 平台收到消息和客户端实际显示分别核验。此次未完成桌面飞书与手机全流程 |

### 证据索引

以下索引适用于本页各表。`N` 为官方接口和本机版本，`R` 为真实 CLI 回环，`T` 为仓库静态或自动化测试，`P` 为飞书平台文档。未覆盖的模型、配置、文件变体、渠道和终端一律记为**未验证**。详见[可重复验证步骤](native-regression-guide.md)。

- **N1**　[Codex App Server](https://developers.openai.com/codex/app-server/)、[同版输入定义](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/v2/turn.rs)、[终端侧聊实现](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app/side.rs)及本机导出的实验 schema。主入口为 `codex app-server --listen stdio://`。`exec --json` 是单独的兼容路径，不能假定它具有交互式审批或原位追加。
- **N2**　[Claude CLI 参数](https://code.claude.com/docs/en/cli-reference)、[终端插问](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw)、[控制请求](https://code.claude.com/docs/en/agent-sdk/user-input)和[权限](https://code.claude.com/docs/en/agent-sdk/permissions)。主入口为 `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`。CLI 帮助给出六种权限模式，未指定时不写该参数。
- **N3**　[Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/)、[终端插问](https://antigravity.google/docs/commands/btw/)、[MCP](https://antigravity.google/docs/mcp/)和 [ACP v1](https://agentclientprotocol.com/protocol/v1/prompt-turn)。主入口为 `agy acp --process-per-session`，配合选中账号的工作目录和配置目录。`session/new` 返回的模式和档位按实际渠道读取。
- **R1**　[三 CLI 输入对照](../scripts/smoke-native-inputs.mjs)比较手工输入与实际构造器，二者共用协议客户端。此前 0.10.92 附加对照还使用裸标准输入输出、81 份合成材料、连续分支、原生取消、重试和配置探针。该历史基线与当前版本重测分开统计。
- **R2**　[同会话计划对照](../scripts/smoke-native-plans.mjs)在 0.10.93 上用三个本机 CLI 分别对比连续使用和冷恢复。每种条件直接与经桥各跑五轮。模拟服务主请求中三端工具名集合逐轮吻合，本机测试配置下分别观察到 12、15、15 个工具名。仅核对目录，不据此推断真实账号权限或工具执行成功。
- **T1**　[传输与错误](../test/native-wire.test.mjs)、[会话写入](../test/native-submission.test.mjs)、[入口矩阵](../test/v01085-mode-matrix.test.mjs)、[计划与追问](../test/v01088-side-sessions.test.mjs)、[独立请求](../test/native-side-boundary.test.mjs)。
- **T2**　[审批](../test/native-consent.test.mjs)、[权限继承](../test/native-policy-inheritance.test.mjs)、[事件](../test/native-events.test.mjs)、[去重](../test/native-delivery-idempotence.test.mjs)、[模型目录](../test/native-catalog.test.mjs)、[渠道边界](../test/native-defaults.test.mjs)、[原件](../test/native-file-contract.test.mjs)。
- **P1**　[接收与去重](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive.md)、[发送与大小](https://open.feishu.cn/document/server-docs/im-v1/message/create.md)、[下载](https://open.feishu.cn/document/server-docs/im-v1/message/get-2.md)、[上传文件](https://open.feishu.cn/document/server-docs/im-v1/file/create.md)和[上传图片](https://open.feishu.cn/document/server-docs/im-v1/image/create.md)。

### 2026-12-26 版本 0.10.99 核验

- Antigravity 1.6.4 的计划对照中，出现了 ACP 先返回终态、会话摘要稍后才变为空闲的情况。0.10.99 在普通对话或计划结束与原生运行状态不一致时复查同一会话。未确认空闲时不抢占，计划转后台仍核对附件归属和待处理审批。见 [H93 回归方法](native-regression-guide.md)。
- Windows 路径只影响本地适配。计划或插问中，已核验附件目录的 8.3 短名和完整名可以对应同一份所选原件。仍核对目录、真实路径、文件状态和原生审批。专项用例 H84-16 覆盖两种入口和两种权限模式。
- Codex 登录仍以系统解析的实际目录为准。Claude 共享目录的瞬时删除冲突只在已有等待时间内重新抢锁。未延长等待时间，也没有重发原生输入。

| 场景 | Codex | Claude Code | Antigravity | 证据与判定 |
|---|---|---|---|---|
| 同一用户新建后继续三轮 | app-server 会话 | 双向 stream-json | ACP | R4。三端均收到保留空白、中文、换行和表情的原文。模拟事件重复投递及重连后各三次主请求 |
| 三张图片、一张新图、纯文字 | 3、1、0 | 3、1、0 | 3、1、0 | R4。每端四次下载、四个原件。模拟服务看到原生历史含图 3、4、4，服务缓存未验证 |
| 主任务期间另开五问 | 独立临时线程 | 独立无工具进程 | 受管临时分支 | R3。三端各五次输入及五份结果。所选追问只用该分支，后续主任务没有插问标记。非并发上限 |
| 计划及补充 | 主线程协作模式 | 原会话计划权限 | 原会话 ACP 模式 | R1、R2、R3。冷热路径分开测，保持任务、确认对象和新附件归属。真实云端工具执行另验 |
| 明确拒收、送达不明 | 交付层处理 | 同左 | 同左 | R4。拒收只补发正文，回执丢失保留结果，用 `/status result` 取回，无第二次主请求 |
| 完成回执与错误示例 | 保留原生错误 | 保留原生错误 | 可能同时出现错误样式正文和 `end_turn` | R4。ACP 无法区分引用与实际错误时保留原文，标明不确定，不能据此断言账号失效 |

- **R4**　[完整进程传输回归](../scripts/smoke-bridge-transport.mjs) 使用三种已安装 CLI、独立工作区、[模拟飞书](../scripts/bridge-transport-fixture.mjs)与本地 HTTP 模型服务。另含 ACP 诊断对照。`plain`、`files`、`path`、`failed`、`unknown` 分开启动，`diagnostic` 仅用于 Antigravity。
- **R3**　[计划回归](../scripts/smoke-native-plans.mjs)、[权限继承](../test/native-policy-inheritance.test.mjs)、[插问会话](../test/v01088-side-sessions.test.mjs)和本次独立的实机五问、ACP 写入与 81 件附件实验。后面三项记录在本地审计报告中，仓库自动化测试覆盖其中的契约，不能替代实机复测。
- **T3**　[消息交付](../test/native-turn-delivery.test.mjs)、[诊断与故障注入](../test/native-reliability.test.mjs)、[卡片来源](../test/card-content.test.mjs)、[身份](../test/session-access-control.test.mjs)。更多限制和复查步骤见[本地变更记录](native-reliability-update.md)。

## 怎样理解覆盖率

- 飞桥命令清单共 **42 个名称 × 3 个引擎 = 126 个路由组合**。下表逐格核对。主命令和别名均计入名称。私聊不带参数的 126 项中，114 项由飞桥识别，12 项转交原生入口。审批码另测。它验证的是谁收到命令，不代表每条命令的全部参数、审批、账号和线上结果都通过。
- 原生取样共 **128 个引擎与名称组合**，其中 26 个同名入口由飞桥识别，102 个进入原生输入路径。各引擎的清单来源不同，不能用这个数当作原生功能总数。目录外还有运行时加载的 Skills、MCP、插件以及不同渠道的模型能力。
- 采用 `node --test test/v01086-native-contract.test.mjs` 复查清单。新增命令、别名、引擎路由或 CLI 版本时，同步更新取样、表格和边界用例。只运行命令解析测试，不得报告“全部原生能力已验证”。

## 三种输入和现有会话

普通、追加、插问、计划和其他操作遵守同一条[原文交付契约](native-input-contract.md)。桥按协议选择模式，传递原话与原件。只有明确的操作名称、必要的路径和来源、无法继承时的资料、确认正文等有单列适配。CLI 自己的系统指令、项目规则和权限配置仍生效。表内“适配”不得当作原生同名接口。

| 入口 | Codex | Claude Code | Antigravity | 证据与局限 |
| --- | --- | --- | --- | --- |
| 新建 | `/new` 先登记，首轮 `thread/start` | 新会话 UUID | `session/new` | T1。新对话不接管最近历史 |
| 普通 | `turn/start` | 写 `user` 事件 | `session/prompt` | N1–3，R1。包含附件时逐项选择下面的方式 |
| 已有会话 | 已有连接或 `thread/resume` | 保留活动进程或 `--resume` | 活动连接或 `resume`、`load` | T1。核对原生标识、渠道、工作区和写入租约 |
| 任务中追加 | `turn/steer` 带 `expectedTurnId` | 同一流写入下一条 `priority=next` | 同一 ACP 会话再发 `session/prompt` 并跟随最后的请求 | R1。不能仅凭写入成功断言当前模型调用已收到，已有工具不会因此回滚 |
| 临时插问 | 优先 `thread/fork` 派生临时线程，分配独立通知队列 | 可恢复时使用 `--resume --fork-session`，不持久化。显式无工具和空 MCP | 受管历史优先 `session/fork`，独立权限回调 | R1、T1。三个均为协议能力上的适配。共享目录中的真实文件变化不会自动隔离 |
| 连续追问 | 同一有效临时线程继续 `turn/start` | 纯文字和附件都沿用有效无工具进程。新问与重建最多附带 20 组插问 | 可恢复时沿用受管临时记录 | T1、连续回环。旧卡、移除已有资料或失效需另开分支或提示过期，不无限复用 |
| 多路插问 | 同权限可共享进程，各有线程 | 各自进程 | 各自 ACP 会话 | T1、实际分支回环。未设固定同时条数。原生、资源和额度仍会影响成功率 |
| 计划 | 主线程 `collaborationMode=plan`，内建指令，沿用实际沙箱与 MCP | 当前 UUID 用原生 plan 参数或控制协议，CLI 决定目录 | 当前 ACP 会话请求 `session/set_mode`，核对后续模式事件 | H93。使用各自主运行器。计划模式、沙箱与工具审批分别记录 |
| 计划调整 | 核验最新回合头再进主线程 | 同一 UUID，核验记录及进程绑定 | 原生会话 ID 及记录一致才续接 | H93。只传新增要求和新增附件，不补历史 |
| 回答问题 | `item/tool/requestUserInput`、主请求支持的 MCP 表单 | `AskUserQuestion` 按原问题映射 | 实测 `ask_question` pending 可伴随 `end_turn`，下一次同会话 `session/prompt` 只收文字 | H92-02、04。计划补图另发新一轮。正文里的 JSON 不触发原生问题。审批另行校验 |
| 确认执行 | 原线程设 `default` | 恢复已设置或经核对的原模式 | 按用户配置恢复主会话 | H93。只发按钮文字。不能跨账号或渠道沿用，不能通用重试。批准原生退出规划另计 |
| 排队与定时 | 到期后走对应普通入口 | 同左 | 同左 | T1。由飞桥调度和重验，不宣称等于原生队列、工作流或后台服务 |
| 切换、恢复、中断 | `/switch`、目标与线程 ID、独立 `exec resume` | 会话 UUID 和原生数据目录 | 受管与桌面记录分离 | T1。已确认取消与结果未知分开，未知不自动重发。换账号恢复的真实云端组合未验证 |
| 压缩 | `thread/compact/start` 只接收 ID | 原生 `/compact` 可指定重点 | `/compact` 交给当前 ACP 入口 | N1–3、T1。用量下降不是完成回执。账户与服务端处理未逐项验证 |
| 模型和强度 | `model/list` 分页、线程和回合覆盖 | 初始化实时目录、`--model`、`--effort` 与原生环境 | `configOptions`、`models`、设置与当前值 | T2。清空覆盖、继承、新值、冲突分别验证，不擅自换模型或改档 |
| 渠道和账号 | 核对来源和运行目录 | 独立账号、原生 Home 和身份指纹 | 按渠道隔离原生目录，官方账户使用登录槽位 | T2。仅显式切换。不能原生承接时明确给出文字摘录范围，历史授权和附件不自动跨渠道转移 |
| 取消 | `turn/interrupt` | 流式中断 | `session/cancel`，支持按 `$/cancel_request` 撤销个别审批 | R1、T2、[ACP 取消](https://agentclientprotocol.com/protocol/v1/cancellation)。不能撤销此前已执行的操作 |
| 重试或断网 | `willRetry` 由 CLI 驱动 | 原生重试与断线事件 | 等原生结果，空目录时最多重新打开同一记录一次 | T1、T2。连接准备与提示词提交分别处理。已提交或状态未知时禁止桥自动创建第二轮 |
| `/goal`、技能、评论、卡片 | 原生目标、命令或主会话 | 原生斜杠命令须位于末块 | 按实际已公布的 ACP 命令与文字入口 | T1、P1。飞桥有保留命令。按钮核对来源，评论有单独受众和回帖说明 |
| 回传与取回 | 卡片、分段和结果取回 | 同左，已配置时提供当前会话文件工具 | 同左，已配置时提供当前会话文件工具 | T2、P1。回传需要真实消息回执。`/status result`、`/btw result 请求码` 仅取回保存的结果，不启动原生任务 |

### 独立分支和工具

0.10.101 的三个接入协议均使用分支能力。终端里的同名命令还有各自的处理。例如 [Codex 终端在分支创建后另设边界](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/app_server_session.rs#L1713-L1715)。从主会话新开插问分支时，飞桥单独传入用户选择的操作名 **【临时插问｜主会话仅供参考】**。有效分支续问不重复发送。原问题、原图、审批与工具权限分别保留。操作名只帮助模型区分任务，不能隔离共享文件或强制模型行为。详见[输入契约](native-input-contract.md)。

1. **Codex** 终端侧聊会自行设置对话边界。飞桥使用协议分支，不自行调用 `thread/inject_items` 或写入 `baseInstructions`、`developerInstructions` 来限制主人的插问。核对来源、工作区和实际沙箱。原生只给出 `readOnly` 时沿用，不再次请求更宽权限。规划复用主运行器。被动分析使用独立入口。
2. **Claude** 交互终端 `/btw` 明确无工具，流式入口实测回复此命令不可用。飞桥传 `--tools ""`、`--strict-mcp-config` 和空目录配置来保留该语义，不用 `--append-system-prompt` 或强制 `--permission-mode plan` 伪装插问。仅有路径的文件无法在这种插问中临时调工具读取。普通和追加不套用该限制。
3. **Antigravity** 终端文档包含默认建议只读的模型指令，允许用户明确要求修改。1.6.3、1.6.4 的本机 ACP 命令清单未见 `/btw`，直接输入会作为文字进入会话。飞桥优先使用独立分支，不再附加 `systemPrompt.append` 或只读行为指令。`always-proceed` 属进程级开关。0.10.96 明确选「均完全执行」后对本人私聊插问启用该开关。旧版仅主进程授权不延伸到独立进程。
4. **实际工具范围** 由 CLI 与账号配置决定。内置读写、编辑、命令行、PowerShell、浏览器、联网搜索、MCP、技能、子 Agent、图像和文档处理分别取决于宿主、配置、工具目录、沙箱和服务。回环验证了工具目录、部分读写请求、原生控制和模拟并发事件。浏览器实际操作、全部 MCP、云端子任务与图像生成均未逐项执行。`kind=read` 也可指数据查询，具名查询可以转交单次审批。详见 [ACP 工具协议](https://agentclientprotocol.com/protocol/v1/tool-calls)。
5. **显示与权限** 工具按会话和 ID 登记，结束一项保留其余活动项。失败、撤销和未知分别展示。只显示可公开的状态和工具字段。需要原主人的授权时，核对发送者、聊天、线程、请求码与有效期。不会把一次授权转换成永久授权。未适配的审批类型和无法验证的选项保留为差异。

**MCP 进程**　同版 Claude 在隔离工作区自动发现项目 MCP。在只传含三个测试服务的配置时，带 `disabled:true` 与 `enabled:false` 的测试服务均启动。桥侧启用时只传受管库启用项并由 CLI 发现独立项目项，实测各启动一次。显式关闭时均未启动。[配置边界与导入规则](configuration-and-security.md#跨引擎-mcp-与项目权限)只适用于测过的接口。不会跨引擎转移审批。

**Claude 结束原因**　2.1.355 的流式回环分别触发了执行次数限制、任务预算和 HTTP 403。桥优先检查结构化结果，保留原生限制，分别提示本轮预算和渠道额度。第一段达到输出上限后，CLI 可以自行继续请求，以最后的回执为准。其他结束原因以[官方结果字段](https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage)和协议模拟验证为限。

### 0.10.96 反重力权限验证

北京时间 2026-12-25，本机 Windows、`agy 1.6.3 acp`，隔离目录和模拟服务。`agy --help` 与实际子进程参数共同确认 `--dangerously-skip-permissions` 属于启动参数。ACP 的 `currentModeId` 仍可回报 `default`，不能据此单独判断授权失效。未把 `always-proceed` 传给 `session/set_mode`。

| 入口 | 授权与协议 | 观察到的结果 |
|---|---|---|
| 主会话、执行中追加 | 明确开启，原进程同一个 `session/prompt` 接入点 | 追加只提交一次，两次工具写入均有测试标记 |
| 本人私聊插问、继续插问 | 独立进程同一授权，`session/fork` 后恢复插问 ID | 各执行一条测试命令。四次合计零次 ACP 审批，主会话 ID 不变 |
| 旧版仅主进程 | 插问进程无免审批开关 | 合成命令触发一次原生请求，拒绝后没有写文件 |
| 规划及交互审批 | 使用原生模式，不添加完全执行开关 | 额外请求由主人逐次处理，拒绝样本未写文件 |

进程开关不保证原生一定免审。当前分支信息、实际工具结果与飞书交付分别验证，未用真实云端任务代测。

### 0.10.94 插问验证

- 2026-12-25 在 Windows 用上述三版真实 CLI、模拟飞书与本机回环服务，分别提交 A、B、C 三张图，再从最新卡片补 D，之后只发 22 次文字。每端在 CLI 输入边界均为 3、1、其后每轮 0 张。Claude 此前在第 22 至 24 轮每轮重新构造 4 张，合计 16 张，修正后只提交 4 张。24 轮连续纯文字的额外拼接从短样本的 11,271 字符降为 0。服务端计费与缓存未测。
- 主任务新增进展时，继续旧回答仍沿用分支快照，新发 `/btw` 才取主会话的较新进展。Claude 在 0.10.96 新问仅参考最近一条匹配分支。0.10.99 按完成顺序取同一身份与会话内最近 20 组有效插问。点旧回答继续仍只沿该回答所在分支。选旧回答、移除旧附件或原生分支失效时，输入卡提示另开分支，结果标记附带的问答和重交件数。
- 三端都不在主会话缺失时自动拼入近期主对话。16 条合成主记录、无可用原生 ID 的对照中，插问保留用户原文，结果提示未继承。需要额外背景时请直接补充，主动回顾和显式摘要分支仍可使用本地文字。
- 反重力同一父记录的并发复制可出现 `TRAJ_STORAGE_V1_BUSY`。在单个 Bot 进程中，仅同一配置目录与父会话的 `session/fork` 等待前一份复制结束。原生提示仍并发提交。复测 5 轮，每轮 5 条，25 张结果卡逐条匹配，主任务后续请求未包含插问标记。外部进程仍可能占用这份记录。
- `always-proceed` 不属于这版 ACP 报告的三个会话模式。飞桥不替独立分支强设 `default` 或打开全局免审批开关。主任务权限未变，插问有额外原生审批时在请求里说明。模型、思考与服务档位一致时默认隐藏例行回执，差异、拒绝与工具状态继续显示。

### 继续插问会提交哪些文件

首轮上传 A、B、C，最新回答继续上传 D，第三轮只发文字，第四轮要求重新分析 A。普通对话及可续接插问的桥侧新增图片为 **3、1、0、0**。三个真实 CLI 的本机主请求中观察到 **3、4、4、4**。追加对照为桥发 **3、1**，主请求 **3、4**。本机 0.10.93 五轮计划对照中，普通文字、三图计划、补一图、仅文字调整、确认的新增图片为 **0、3、1、0、0**，模拟服务主请求内观察到 **0、3、4、4、4**。反重力另有辅助请求。CLI 的上下文重放与服务端缓存分开计量。即使桥不重复构造文件，也不能保证不重传历史或不耗费额外额度。

2026-12-26 再测。三端各走 24 轮纯文字、24 轮含图连续插问，以及从旧回答另开和清除后新问。点第一张已使用过的回答另开时，重新提交保留的 A、B、C 和当时的问答，未混入 D。已存在的文件复用本机原件。本次原话与历史数据分块。ACP 1.6.4 在构造上游正文时会拼接相邻文本块，桥在第二块开头保留分隔，并累计文本字节提示长文风险。

Codex 0.179.0 的 `thread/fork` 提供 `lastTurnId` 和 `beforeTurnId`。对照中，持久主线程可按末回合建立临时分支。同一个 app-server 上的临时插问线程按末回合、按下回合之前以及整条分支三种调用均返回 `no rollout found`。不能按参数名推定可恢复任意旧卡。Claude 的终端浮层单次答复，与桥提供的连续卡片操作有差异。ACP 当前接入尚未验证按任意历史回合分支。

页面里“沿用”表示此前选中且已向相同原生会话提交的附件，不能由此推断压缩后的模型上下文一定包含原件。切换旧卡、另开分支或取消部分文件时需核对当前清单。重用本地原件不等于省略重新提交的原生输入块。

<a name="attachment-evidence"></a>

## 附件接入差异与回归样本

2026-12-26 本地修订把 Codex app-server 的原话与文件定位信息分开。`turn/start`、`turn/steer`、插问和计划的原文均是独立 `text` 块。需要路径、缺件信息时使用另一个 `text` 块。已验证由 CLI 自行补路径的原生图片不重复添加地址。`codex exec` 的纯文字入口仍需在文本中附上必要位置。

同批 81 件的本机协议对照中，Codex 传 11 个图片块、6 个音频块、64 个原件路径。Claude 传 15 个图片块、3 个 PDF 块、24 个原生提及、39 个原件路径。Antigravity 传 19 个图片块、8 个音频块、13 个资源块、41 个资源链接。分组按每个文件的主要传递方式，未把编辑地址重复算成文件。三端四种输入均只有一份原话块。ACP 原生包装和 Claude 原生展开引用发生在桥发送之后。

### 本次逐项实测

每类以本次样本为准。**内容**含 CLI 打开原件的特定内容块，例如 Codex 的 `localImage`。**引用**指原生 `@"..."` 或 `resource_link`。**路径**是模型看到文本中的文件地址，能否读取取决于工具。文件旁的地址元数据不算第二份文件正文。

此前版本的附件构造器基线单列。四类载荷分别测普通、追加、插问和规划。每类先用同批 81 份，再测 10 份或 11 份的混合批次。3 × (4 × 81 + 2 × 10 + 2 × 11) = **1,098 个对照位置**，共 24 对。A 组手工构造原生块，B 组调用生产构造器。真实 CLI 各自向本机服务发送了合计 38 次请求，包含追加预备轮和辅助请求。比对了媒体、哈希、路径、文本标记和 CLI 终态。插问及计划在这张表里验证载荷构造，真实分支生命周期另测。未用 81 个文件做云端或飞书整批压力测试。

| 引擎 | 直接内容 | 其中 CLI 转换 | 原生引用 | 仅路径 |
| --- | ---: | ---: | ---: | ---: |
| Codex，回环模型目录声明支持 audio | 17 | 3 | 0 | 64 |
| Claude Code | 18 | 5 | 24 | 39 |
| Antigravity，回环 ACP 声明 image、audio、embeddedContext | 40 | 0 | 41 | 0 |

| 样本类型 | Codex | Claude Code | Antigravity |
| --- | --- | --- | --- |
| JPG、JPEG、PNG、WebP、无扩展名真图 | localImage | image | image |
| GIF、BMP | localImage，本机 CLI 转 PNG | image，BMP 转 PNG | image，原始字节 |
| AVIF、HEIC、HEIF、RGB TIFF | 路径 | image，本机 CLI 转 PNG | image |
| SVG、ICO、PPM、带签名的 TGA | 路径 | 路径 | image |
| 其他 TIFF 样本、伪 JPG | 路径 | 路径 | resource_link |
| 普通 PDF、带公式图表的论文、扫描 PDF | 路径 | document，保留 PDF 原件 | resource，保留 PDF 原件 |
| Word、Excel、PowerPoint 的旧二进制和 OOXML，含多工作表 XLSX | 路径 | 路径 | resource_link |
| WAV、MP3、M4A、Ogg、Opus 容器、纯音频 WebM | 模型目录明确支持 audio 时为 audio，否则路径 | 路径 | audio |
| FLAC、AAC | 路径 | 路径 | audio |
| AIFF | 路径 | 路径 | resource_link |
| MP4、M4V、MOV、WebM、AVI、MKV、3GP、MPEG、WMV、FLV | 路径 | 路径 | resource |
| TXT、CSV、TSV、Markdown、TeX、日志、JSON、XML、YAML、SQL、TOML、HTML、Notebook、Python、JS、TS、Java、C、C++、C#、MATLAB、无后缀文本 | 路径 | 可以无损表示为原生文本引用且设置允许时使用 `@` | resource_link |
| 带 BOM 的 UTF-16LE 合成样本 | 路径 | 2.1.355 实测可展开引用 | resource_link |
| 含 `#` 的路径、ZIP、RAR、7Z、二进制、NumPy 数据、无扩展名二进制和本批未知样本 | 路径 | 路径 | resource_link |

- 飞桥只核对来源、文件身份、字节数、魔数、容器和有限的编码信息，不自动提取文档、识别图片、转录、转码、缩小、解压或拼接正文。上述编码变化出现在 CLI 内。没有通过动画帧完整性或渲染效果验收。
- Codex 0.179.0 和 0.180.0 自行把图片原件地址置入[原生图像边界](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/models.rs#L2109-L2118)，飞桥不再二次添加。未验证版本保留地址。按容器和模型能力选择 `audio`。这两个版本的[单段边界](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/models.rs#L1946)为 50 MiB，超出后保留原件地址。
- Claude 原生内容块不携带可编辑文件地址，桥另给一次路径元数据。可展开的文本引用要放在图像之后。原生斜杠命令保留最后位置。CLI 设置关闭文件提及、引用容易歧义、编码未确认时改交原件路径。展开量由 CLI 决定。不能把 `@` 与文件正文划等号。
- ACP 依据[实时声明](https://agentclientprotocol.com/protocol/v1/content)组装。1.6.3、1.6.4、1.6.6 回环的实测边界为单块解码后 20 MiB、合计 30 MiB。多一字节会拒绝该批。仅这三个已复核版本将不能容纳的块改为原件链接并列出，其他版本须复验。`resource_link` 实测到模型请求时是文件地址。不得称为“原件已由模型读取”。
- 同版 ACP 的主模型请求中，内嵌图片和声音没有文件地址，文档或视频的资源 URI 也未保留。飞桥在 1.6.3、1.6.4 和 1.6.6 上为经核验的主人直传件补一个独立的 JSON 地址清单（`attachmentPaths`），不复制正文。首段命令保持原位，原生链接不再列入。早期 1.6.3、1.6.4 的 81 件对照从 41 个可观察地址增至 81 个，主体媒体仍为 40 件。辅助请求可能只包含部分资料。其他版本及非主人输入不增加清单。
- 依次核对下载、待提交、写入、受理、明确拒绝、结果未确认、原生工具成功返回和交付。只对有匹配工具 ID、绝对路径和成功终态的结构化读事件报告成功。工具可能仅读取一页。Codex 一般 Shell 输出不作为成功读取证明。
- 选择同一批内的重复资源仅保留一次，两个消息提交的相同字节依旧是两份。重试、回到早先卡片或改选材料时单独核对来源和现有文件。见[原件校验](../src/attachments/native-upload.mjs)、[送达说明](../src/attachments/delivery.mjs)及[三引擎核验流程](audit-and-upgrade-checklist.md#attachment-delivery)。

## 42 个飞桥命令名称

**原生** 表示飞桥直接调用对应协议。**适配** 表示借助原生能力、缓存或本地状态组织操作。**本地** 表示由飞桥管理。**转交** 表示飞桥不消费这个命令，按原有消息通道发送。**提示** 表示当前适配入口没有对应操作并会告知用户。

| 命令 | Codex | Claude Code | Antigravity | 范围与差别 |
| --- | --- | --- | --- | --- |
| `/actions` | 本地 | 本地 | 本地 | 打开操作卡，不切会话。 |
| `/approve` | 转交 | 转交 | 转交 | 三端仅在主人私聊、后接飞桥的 16 位请求码时由桥接层核对请求。其他私聊内容转交原生接口。 |
| `/branch` | 适配 | 适配 | 适配 | 同 /fork，创建可切换的独立会话。 |
| `/btw` | 适配 | 适配 | 适配 | 独立请求，不写入主对话。可同时提交多条，实际费用由渠道决定。 |
| `/clearqueue` | 本地 | 本地 | 本地 | 清等待项与未提交的补充，不撤销已受理的原生操作。 |
| `/clearqueueall` | 本地 | 本地 | 本地 | 清除当前 Bot 各聊天的等待项，保留执行中的主任务。 |
| `/compact` | 原生 | 原生 | 转交 | Codex 仅 threadId。Claude 支持保留重点。反重力由 ACP 处理。 |
| `/confirm` | 本地 | 本地 | 本地 | 复验目标、权限与预览快照后再执行确认操作。 |
| `/context` | 适配 | 适配 | 适配 | 依据会话和原生用量给出上下文状态。 |
| `/cron` | 本地 | 本地 | 本地 | 飞桥调度。派发时重验归属、所选文件和任务状态。领取、派发和原生完成分别核验。 |
| `/del` | 本地 | 本地 | 本地 | 同 /delete。 |
| `/delete` | 本地 | 本地 | 本地 | 预览飞桥会话和关联历史，另行确认。受保护的父子关系不能破坏。 |
| `/deny` | 转交 | 转交 | 转交 | 三端仅在主人私聊且携带飞桥请求码时由桥接层拒绝该次请求。 |
| `/diff` | 本地 | 本地 | 本地 | 默认查看已捕获的变化。git 查看已跟踪改动，explain 另开分析请求。 |
| `/effort` | 适配 | 适配 | 适配 | 校验原生模型和渠道支持的推理强度，保存会话选择。 |
| `/fast` | 适配 | 转交 | 提示 | Codex 设置服务档位。Claude 私聊由 CLI 处理。反重力无相同的 Codex 档位。 |
| `/fork` | 适配 | 适配 | 适配 | 优先使用原生派生。摘要分支与完整分支分别标注。 |
| `/goal` | 原生 | 转交 | 转交 | Codex 原生目标接口，附件另走首轮输入。Claude 与反重力接受原命令。 |
| `/help` | 本地 | 本地 | 本地 | 查看当前 Bot 的飞书帮助。 |
| `/how` | 适配 | 适配 | 适配 | 同 /now。 |
| `/list` | 适配 | 适配 | 适配 | 列出可访问的历史会话。列表不自动绑定。 |
| `/mode` | 转交 | 转交 | 适配 | 反重力查看或切换后续任务的授权模式。 |
| `/model` | 适配 | 适配 | 适配 | 查看或选择当前渠道模型，支持范围取决于该渠道和引擎。 |
| `/new` | 本地 | 本地 | 本地 | 创建独立会话，按需在第一轮取得原生 ID。 |
| `/now` | 适配 | 适配 | 适配 | 展示正在运行的任务和状态。 |
| `/plan` | 适配 | 适配 | 适配 | 原会话的原生计划模式。按钮、确认凭据和展示由飞桥提供。`/plan full` 查看最新方案与动作，执行前核对当前原件且不重传 |
| `/provider` | 本地 | 本地 | 本地 | 飞桥管理渠道和账号选择。受管会话在切换时检查兼容性。 |
| `/queue` | 本地 | 本地 | 本地 | 查看主任务排队与暂存资料。 |
| `/recap` | 适配 | 适配 | 适配 | Codex 优先最近 8 轮可见文字，不强制 JSON。Claude 同渠道优先临时原生 `/recap`。反重力和明确的文本回退使用最近记录 |
| `/rename` | 适配 | 适配 | 适配 | 修改选中会话的标题。同步范围随原生记录类型变化。 |
| `/reset` | 本地 | 本地 | 本地 | 重置当前对话上下文，保留渠道设置。 |
| `/resume` | 适配 | 适配 | 适配 | 无参数同 /list，有参数同 /switch。 |
| `/review` | 适配 | 适配 | 适配 | 以已捕获变化为范围。Codex 优先原生 review/start，其他为临时分析。原文携带附加要求。 |
| `/rm` | 本地 | 本地 | 本地 | 同 /delete。 |
| `/sessions` | 适配 | 适配 | 适配 | 同 /list。 |
| `/side` | 适配 | 适配 | 适配 | 同 /btw，支持按编号取消。 |
| `/status` | 适配 | 适配 | 适配 | 展示当前 Bot、主任务和原生会话的可观测状态。 |
| `/steer` | 原生 | 原生 | 原生 | 活动轮次内逐条追加。Codex 用 turn/steer，Claude 写活动进程，反重力用 session/prompt。 |
| `/stop` | 适配 | 适配 | 适配 | 停止当前主任务或受管后台任务。独立插问用其自己的取消入口。 |
| `/stopall` | 适配 | 适配 | 适配 | 仅针对当前 Bot 允许控制的受管任务，独立插问按请求编号取消。 |
| `/switch` | 适配 | 适配 | 适配 | 显式选择可访问会话，核对同一会话的写入租约。 |
| `/usage` | 适配 | 适配 | 适配 | 当前会话用量。Codex 和反重力可查受支持的额度，Claude 读现有用量事件。 |

## 原生名称取样及同名入口

Codex 取自[同版本 TUI 命令枚举及别名](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/tui/src/slash_command.rs#L12-L93)，含受开关控制、调试和终端界面专用项。TUI 的菜单处理不等于 [App Server 协议](https://developers.openai.com/codex/app-server/) 会执行同名文字。例如，`/side` 在终端内受当前焦点约束，飞桥使用临时派生接口实现并行。下面列出的调试和管理名称仅核对路由，未执行。

Claude 使用隔离目录下 [流式 CLI](https://code.claude.com/docs/en/cli-reference) 初始化返回的 commands。终端浮层不一定在该列表中。[原生 /btw](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw) 不具备工具访问能力，沿用最近 20 组插问。私聊 `/fast` 的回环对照中，CLI 接受 off，对 on 明确返回当前 Agent SDK 不可用。支持性以实际客户端和账号回执为准。

Antigravity 使用 [ACP 接入](https://antigravity.google/docs/ide/extensions/acp/) 的 available_commands_update 和 [内容块协议](https://agentclientprotocol.com/protocol/v1/content)。会话初始化同时报告 resume、close、load、list、additionalDirectories、fork 与图像、音频、内嵌上下文支持。能力声明只作为请求构造依据。

### Codex CLI 0.179.0

本次取样 72 个名称。飞桥识别其中 17 个同名入口，55 个交给引擎输入路径。

- 飞桥识别 `/model`、`/review`、`/rename`、`/new`、`/delete`、`/resume`、`/fork`、`/compact`、`/recap`、`/plan`、`/goal`、`/side`、`/btw`、`/diff`、`/status`、`/usage`、`/stop`
- 原样转交 `/presets`、`/daybreak`、`/ide`、`/permissions`、`/keymap`、`/vim`、`/setup-default-sandbox`、`/experimental`、`/approve`、`/memories`、`/skills`、`/import`、`/hooks`、`/archive`、`/worktree`、`/app`、`/init`、`/config`、`/voice`、`/persistent`、`/agents`、`/dot`、`/copy`、`/export`、`/raw`、`/tui`、`/mention`、`/daemon`、`/rc`、`/remote`、`/warnings`、`/cd`、`/pwd`、`/cwd`、`/debug-config`、`/title`、`/statusline`、`/theme`、`/pets`、`/pet`、`/mcp`、`/apps`、`/plugins`、`/logout`、`/quit`、`/exit`、`/feedback`、`/rollout`、`/ps`、`/clean`、`/clear`、`/test-approval`、`/subagents`、`/debug-m-drop`、`/debug-m-update`

### Claude Code 2.1.355

2026-12-24 使用本机 2.1.355 的 `stream-json` 发送 `initialize`，在隔离配置下返回 44 个命令名称，与 2.1.352 样本相同。飞桥识别其中 7 个同名入口，37 个交给引擎输入路径。命令注册不代表该入口能执行所有交互式命令。

- 飞桥识别 `/compact`、`/context`、`/effort`、`/model`、`/recap`、`/rename`、`/usage`
- 原样转交 `/__remote-workflow`、`/agents`、`/auto-mode-setup`、`/autocompact`、`/batch`、`/claude-api`、`/clear`、`/code-review`、`/color`、`/config`、`/dataviz`、`/debug`、`/deep-research`、`/doctor`、`/fast`、`/fewer-permission-prompts`、`/focus`、`/goal`、`/heapdump`、`/init`、`/insights`、`/list-agents`、`/loop`、`/mcp`、`/output-style`、`/plugin-authoring`、`/reload-plugins`、`/reload-skills`、`/run`、`/run-skill-generator`、`/security-review`、`/simplify`、`/team-onboarding`、`/update-config`、`/verify`、`/workflow-authoring`、`/workflow-launch-exec`

### Antigravity 1.6.3 与 1.6.4

本次取样 12 个名称。飞桥识别其中 2 个同名入口，10 个交给引擎输入路径。

- 飞桥识别 `/plan`、`/usage`
- 原样转交 `/agy-customizations`、`/antigravity-guide`、`/browser`、`/compact`、`/goal`、`/grill-me`、`/learn`、`/run-workflow`、`/schedule`、`/swarm`

## 仍存在的边界

| 来源 | 当前行为 | 处理方式 |
| --- | --- | --- |
| 飞书输入表单 | [max_length 范围为 1 至 1000](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/interactive-components/input.md) | 在等待输入期间可直接在底部聊天框发长文。飞桥只传实际收到的原文。 |
| 飞书发送 | [卡片和富文本请求体最大 30 KB，文本最大 150 KB](https://open.feishu.cn/document/server-docs/im-v1/message/create.md) | 28000 字节是本地卡片展示余量。长回答另发或分页，不能用预览代替提交原文。 |
| 飞书资源 | [消息资源下载上限 100 MB，错误码 234037](https://open.feishu.cn/document/server-docs/im-v1/message/get-2.md) | 资源未到本机时告知未取得原件。可在可信工作区提供可读路径或由用户拆分。发回飞书的附件另受发送权限和接口约束。 |
| 原生协议 | [Codex 0.179.0 的 thread/compact/start 只有线程编号](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs#L1300-L1302) | 附带要求时明确提示两者均未提交，避免丢弃要求后擅自压缩。Claude 支持原生重点参数。 |
| 原生目标 | [Codex 0.179.0 的目标字段上限为 4000 个 Unicode 标量](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/protocol/src/protocol.rs#L4648-L4659) | 先提交完整原文。明确拒绝后才提供普通消息单次发送入口。不会自动重送或把普通消息说成持续目标。 |
| 原生长输入 | agy 1.6.3 与 1.6.4 的回环样本含 15 字节前缀，191985 字节正文保留，191986 字节样本末标记缺失 | 飞桥提交全文并提醒检查末尾。该观察不构成所有上游的通用上限。 |
| 转发卡片（0.10.100） | 飞桥在接收侧处理可见正文、表格、显式绘图字段、独立图和组合图。核验后的主人私聊使用完整解析额度，其余来源保留 24 张图及结构保护。 | 普通入口逐条处理，纯图等待要求。打开输入卡时只暂存，用户提交后按原生文本和附件接口交付。按钮及命令示例不触发操作。详见[契约](native-input-contract.md)。 |
| 显示与历史适配 | 6000 字仅用于回答分段。跨渠道时的本地原文摘录默认最多选 40 条、总预算 24000 字符、每条 2400 字符 | 历史摘录和本轮输入分开。跨账号或跨渠道切换不自动转交全部历史。详见[上下文承接代码](../src/providers/context-handoff.mjs)。 |
| 模型与渠道 | 输入窗口、模型能力、并发配额、限流、CLI 版本和服务可用性 | 由实际回执判断。发出了消息、CLI 接收、上游接收、模型成功理解分别核实，不能静默裁切或将请求失败当作成功。 |
| 本地传输 | 需要 Base64 的协议要在 Node 中构造单条 JSON，受运行时单字符串容量与可用内存约束 | 编码前核对二进制总量，超过可构造范围时提示未提交。不会把一次用户操作自动拆成多轮计费请求。 |
| 本地交互和安全 | 底部无标记回复对应一处输入。每聊天保留一份当前方案。输入窗口 10 分钟，普通暂存和回答入口 30 分钟 | 已提交的插问分别运行。有效期只管理临时关联。保护群聊、审批、撤回、单写者、跨账号隔离及危险操作确认。 |
| 现有设置 | 显式配置的张数、字节、暂存和无进展超时仍生效。未核验来源和群聊沿用原有容量保护 | 这些是本地设置，不代表引擎上限。详见[配置与安全](configuration-and-security.md)。 |
| 飞桥自有功能 | 普通任务队列保持按会话写入。定时调度保留频率和任务数量保护，变化预览有快照预算，显式回顾可使用近期文字，插问不自动补主对话 | 本地队列不限制独立插问。遇到部分差异要告知范围。未实测的交互式终端功能、线上渠道及平台组合保留为未验证。 |

## 本机桌面补测（2026-12-24）

| 入口 | 证据及边界 |
| --- | --- |
| Codex | 两个合成账号、同名模型、不同工作区、模拟目录和原生协议回复。真实路由、账号记录、会话存储和连接池分别及组合验证。主人有权访问的同一 Home 历史仍按现有归属规则展示。 |
| Claude | 对隔离渲染界面注入慢回复、空目录和旧 IPC 字段。将实际保存载荷交给配置编辑器，真实 CLI 对本机回环服务发出所选模型和 `high`。未验证云端实际预算。 |
| Antigravity | 原生 ACP 支持的选项独立解释。目录模拟验证渠道别名与默认选择，真实 CLI 在模拟服务 A、B 切换并返回原渠道。不能据此确认任意第三方账号可用。 |
| 共用桌面层 | Edge 加载本地渲染代码与模拟 IPC。并发检查、迟到结果、恢复提示和配置预览有独立回归。未安装到生产桌面，移动端仍需真机验收。 |

### 隔离版本对照

以下为 12 月 24 日的旧版对照。仅在测试目录用本机已有二进制文件逐端替换测试进程。Codex 0.177.3、Claude Code 2.1.352 和 2.1.346、Antigravity 1.6.1 的普通四轮和追加对照均使用合成图片和本机服务。旧版 Antigravity 默认返回 `gemini-3.1-pro-low`，当时的 1.6.3 在该隔离环境默认返回 `gemini-4-neon-high`。显式选择相同的 `gemini-4-neon` 与 `high` 后复测。原生默认的差异须单独报告。检查器对不同版本给出变更提示，不能将提示视为不兼容结论。

Claude 2.1.355 回环还测试了两个可选 MCP。故意让其中一个在初始化时无响应，原生状态由 `pending` 转为 `failed`，另一个正常返回。用新的隔离进程恢复后，两者均为 `connected`。本项只验证本机合成服务，超时原因按试验条件记录，不能据此把所有失败归因为超时。

## 复查入口

[命令解析](../src/commands/parser.mjs) · [独立请求](../src/commands/task-interactions.mjs) · [上传身份和编码](../src/attachments/native-upload.mjs) · [三引擎九入口回归](../test/v01085-mode-matrix.test.mjs) · [L0–L5 规范](audit-and-upgrade-checklist.md#core-principles)
