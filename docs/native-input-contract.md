# 原文交付与计划确认契约

**0.10.97 补充**　普通文本按来源只解包一次。若用户粘贴 `{"text":"/stop","note":"例子"}`，整段都是正文。已解包的普通消息在队列、撤回、来源不明等场景仍核对原消息，不能靠猜测 JSON 外形解析出内部命令。

Codex app-server 对有附件的请求保留独立的原文 `text` 块。文件定位、缺件说明放在另一块，图片、音频沿用其原生输入类型。`codex exec` 受单一文本参数约束，两者分别验证。

转发的飞书卡片只取可见文字、表格显示值和图片引用，忽略回调、操作值与隐藏字段。通过独立 JSON 字段说明来源和是否缺失，禁止插入角色、工具禁令或答题要求。纯图卡片只暂存图。先核验主人私聊身份，再读取完整内容。群聊与未核验预览保留结构和数量保护，预览不全不能用来认定没有正文。

选择「继续插问」绑定到那张卡的分支。Claude 新发的 `/btw` 按完成顺序参考最近 20 组仍有效的同一身份与配置的插问。旧卡续问只沿选中分支。仍持有原生分支时不附加问答。需要重建时，新问题保留独立的原生文字块。另一文字块用 `previousSideExchanges` 只列当时可用的 `question` 和 `answer`，剔除桥已知撤回来源，不带角色要求、审批字段或主聊天记录。原生程序可以合并文字块，因此只能确认桥提交时分开。已经交给原生的内容不能靠飞书撤回从原生历史中抹掉。详见[版本差异](native-reliability-update.md)。

适用于 0.10.97，2026-12-26 北京时间核对。版本为 Codex CLI 0.179.0、Claude Code 2.1.355、Antigravity CLI 1.6.4。1.6.3 的历史证据单独保留。本机回环使用已安装的 CLI，模型服务、账号、附件和飞书消息均为测试数据。真实服务、正式 Bot 和设备上呈现的结果需要另行验证。

## 哪些文字可以进入用户请求

1. 传递用户原文。去除明确命令及一个语法分隔符，保留余下换行、空格、代码、斜杠和技术示例。飞书富文本只能交付平台提供的内容。原生协议的 JSON 编码不算改写。
2. 保留有依据的上下文数据。原生记录已持有的内容优先复用。临时插问无法继承主会话时只提示，不自动复制主对话。用户明确选择的文字回顾、摘要分支或渠道交接另按入口说明处理。审批说明、路由提示、计时和工具状态只在界面展示。不能把飞桥的展示文字再塞进历史。
3. 只附传输需要的材料。按[附件实测](native-capability-matrix.md#attachment-evidence)选原生块、原生引用或原件地址。需要额外地址时只附一份定位信息。没有工具时，地址无法保证读取。附件被选中、提交、用工具读取、模型理解四件事分别取证。
4. 用户明确选择操作时，采用原生协议字段或可见操作名。规划、修改、插问与追加不能暗添角色、语气、输出顺序、工具禁令、强制 JSON 或写作字数。原生 CLI 内建模式、用户规则和安全审批仍有效。
5. 文档评论包含发言来源、公开范围、回帖方和原始请求。引用与历史回复没有额外操作授权。回帖前由代码复核作者、原评论指纹、有效期、解决状态和凭据。普通 JSON 示例不创建问题，更不批准工具。
6. 诊断探活仅在显式测试模型时使用合成 `ping`，不拼入用户任务，无权代替真实能力测试。`/review`、`/diff explain`、`/recap` 分别携带可见动作和差异或近期对话。Codex 优先 `review/start`，仅明确拒绝此入口且未受理时走文字审查。回顾不要求输出指定 JSON。Claude 同渠道优先原生 `/recap`。这些文字操作不具备主任务执行权限。

## 模式和授权

| 用户入口 | Codex | Claude Code | Antigravity |
| --- | --- | --- | --- |
| 新建与继续 | `thread/start` 或 `thread/resume` 后 `turn/start` | stream-json 的 user 输入或恢复 UUID | `session/new`、`resume` 或 `load`，再 `session/prompt` |
| 执行中追加 | `turn/steer` 绑定回合 | 同一在途进程的下一条 user 消息 | 同一会话再次 prompt，跟踪后一个回执 |
| 主人插问 | 优先临时 fork，继承已核验范围 | 流式入口用无工具、无 MCP 的临时分支，文字和附件均可续接 | 优先在受管会话 fork。「均完全执行」授权独立进程。旧版仅主进程授权不扩展，不强设 default |
| 主人计划 | 当前线程 `turn/start` 设置 `collaborationMode.mode=plan`，`developer_instructions: null` | 当前 UUID 使用 `--permission-mode plan`，未指定权限时先读取原生模式，再请求 `set_permission_mode` | 同一 ACP 会话请求 `session/set_mode` 为 `plan`，原工作区与 MCP 配置不变 |
| 计划答复 | 只按原生 `item/tool/requestUserInput` 的线程、回合、问题 ID 和请求生命周期答复 | 只按原生 `AskUserQuestion` 的原始问题映射文字 | `ask_question` 为 pending 且返回 `end_turn` 时，同会话再交一次文字。只呈现公开问题，不展示原始工具参数 |
| 计划修改 | 校验最新回合头，原线程只收新增量 | 同一 UUID 的热进程或 `--resume` | 复用或重新打开相同 sessionId，核验实际模式和身份 |
| 计划确认 | 同线程切回 `default`，只发「确认执行」 | 同一 UUID 恢复用户原有模式，仅交确认动作 | 同会话恢复原配置，仅交确认动作 |

### 仍由飞桥承担的边界

- **规划和执行** 使用同一主会话，互斥占用写入位置。临时插问可并行。飞书卡片负责展示、一次性确认与取消。原生计划模式影响模型行为，沙箱和审批控制工具权限。规划期间可能运行检查，也可能发生写入。请核对原生请求。批准工具与确认整份方案是两个不同动作。
- **Codex** 请求主线程内建计划模式，保留真实沙箱、审批与 MCP。模型返回完成的 `plan` 项才显示确认按钮。调整和确认前用 `thread/turns/list` 只读最新回合头，要求同一已完成回合。下一次普通输入只对该进程内由桥切入计划的线程恢复默认协作模式。`exec` 单独入口没有这条计划接入路径。不会改发普通文本、改用别的账号或调用适用于新线程的 `thread/prepareApprovedPlan`。
- **Claude** 明确指定权限则在规划后按该设置恢复。未指定时，从 `initialize.current_permission_mode` 取证，原生报告 `default` 对应 CLI 参数 `manual`。只在原身份、原配置、同一会话和记录一致时复用。不会凭历史回报重造免审批开关。工具请求交由主人决定，批准 `ExitPlanMode` 可能在本轮直接执行，随后不再产生一次确认。持续 plan、原模式缺失或身份无法核对时不自动提权。
- **Antigravity** 选中 plan 会用原生规划入口，不在规划进程使用 `always-proceed` 对应的免审批开关。恢复执行时尊重原配置。ACP 的空回执只证明请求已完成，后续更新才能确认实际模式，矛盾回报停止本次规划。受保护密钥和未选中的受管附件仍有边界。`ask_question` 的文字答复与新增文件分开交付。被动回顾或差异说明的隔离配置只用于这些操作。
- **历史范围** 原会话的计划不复制聊天记录。显式回顾优先使用原生记录，Codex 最多取最近 8 轮可见文字。需要本地文字回顾时取最近 12 条已受理记录。这个取值不适用于插问。Claude 新发插问或从旧卡派生时最多附带 20 组同会话插问，卡片显示附带数量。点最新回答继续时由 CLI 管理上下文，不按 20 组重开。
- **续接与分支** 同一条可用分支只交新增内容。变更历史附件或选择已经续接过的旧回答时，按所选分支重新交付保留资料并显示旧件与新增数。移除无法撤回已提交内容。要排除历史资料，请新开会话。原生分支可能看不到主任务后来的变化。
- **提示与执行** 常规参数回执默认隐藏。比较用户选择、传入值及原生回报时分别核对各字段。未返回服务等级本身不代表降级。原生审批、设置差异和失败原因仍保留。

## 从用户角度核对

发 `/plan 用这三张图准备报告` 后，正文只有“用这三张图准备报告”。通过 `/plan adjust 把结论移到开头` 再上传一张图，桥只发调整文字与新图。真实问题按对应问题卡答复。如果模型只返回 JSON 示例，飞桥按普通输出展示。需要澄清时继续用 `/plan adjust`。

发 `/plan full` 查看最新方案、选中附件与确认动作。点击「确认执行」或按卡片编号确认后，核对主人、会话、账号、渠道、最新记录与文件，原会话只收到“确认执行”。这是可见按钮动作。不会另发目标、答复、计划、附件或工具指令。卡片 30 分钟内有效，不进入通用重试缓存。撤回、身份变化或切换会话使旧确认失效。取消只对当前请求或卡片有效，不能撤回已进入 CLI 的记录或已完成的工具操作。

## 可复现检查

在隔离副本按[回归步骤](native-regression-guide.md)执行。协议版本扫描、入口断言、模拟故障、真实 CLI 回环、真实上游和客户端显示分开归档。每加一条限制先填写来源 A–H、证据和版本、用户配置、必要性、替代方案、回归用例。

| 路径 | 对照与失败条件 |
| --- | --- |
| [任务正文](../src/commands/task-context.mjs) · [请求与卡片](../src/commands/task-interactions.mjs) | [H92 原文与权限](../test/v01092-native-intent.test.mjs) · [会话与跨轮](../test/v01088-side-sessions.test.mjs)。逐字核对，拒绝夹带展示消息、旧图、假问题或重复确认 |
| [Codex 协作模式](../src/codex/plan-mode.mjs) · [请求绑定](../src/codex/native-requests.mjs) | [按线程答复](../test/native-consent.test.mjs)。并行问题、敏感字段、关闭、撤销、审批混淆分别测试 |
| [Claude](../src/claude/bridge-runner.mjs) · [ACP](../src/antigravity/acp-client.mjs) | [ACP 事件](../test/antigravity-acp.test.mjs) · [模式和工具边界](../test/v01083-antigravity-and-stability.test.mjs)。错位、过期或权限扩大时停止 |
| [CLI 扫描](../scripts/check-native-protocols.mjs) · [本机回环](../scripts/smoke-native-inputs.mjs) | 对照首轮、追加和计划。核对参数、路径和请求次数 |
| [原会话与凭据](../src/runtime/native-plan.mjs) · [五轮回环](../scripts/smoke-native-plans.mjs) | [H93](../test/v01093-native-plans.test.mjs) 检查同一会话、会话变动、工具、权限、附加输入、确认与取消。脚本不发送飞书消息 |

协议参考：[Codex App Server](https://developers.openai.com/codex/app-server/)、[Claude 权限](https://code.claude.com/docs/en/permissions)、[Claude 终端插问](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw)、[Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/)、[Antigravity 模式](https://antigravity.google/docs/cli/modes/)。终端文档与实际连接协议分开核对。本机三版复测使用 Windows、Node 24.22.3，原生计划和答复各走独立测试，不代表所有版本通用。
