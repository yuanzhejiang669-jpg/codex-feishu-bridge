# 飞桥与原生引擎的能力对照

适用于 v0.10.90 的已授权主人私聊。更新于 2026-12-23。

**原生接口能接收、用户已有权限、飞书已经送达的输入，飞桥不额外按内容、数量或运行总时长拒收。** 有同名入口时先核对操作范围。任何额外限制都要说明来源、用户可见的影响与替代方式。适配原生接口不得自动提高工具权限。

## 怎样理解覆盖率

- 飞桥命令清单共 **42 个名称 × 3 个引擎 = 126 个路由组合**。下表逐格核对。主命令和别名均计入名称。它验证的是谁收到命令，不代表每条命令的全部参数、审批、账号和线上结果都通过。
- 原生取样共 **128 个引擎与名称组合**，其中 26 个同名入口由飞桥识别，102 个进入原生输入路径。各引擎的清单来源不同，不能用这个数当作原生功能总数。目录外还有运行时加载的 Skills、MCP、插件以及不同渠道的模型能力。
- 采用 `node --test test/v01086-native-contract.test.mjs` 复查清单。新增命令、别名、引擎路由或 CLI 版本时，同步更新取样、表格和边界用例。只运行命令解析测试，不得报告“全部原生能力已验证”。

## 继续插问会提交哪些文件

沿用最新回答，保留已选历史附件，依次发三张图、补一张图、再问文字。三次新增图像输入分别是 3、1、0。用 Windows 上的 Codex CLI 0.179.0、Claude Code 2.1.355 和 Antigravity CLI 1.6.1 对本机模拟服务验证。服务收到的主请求可包含 3、4、4 张历史与新增图片。测试不测量线上额度、缓存命中或理解质量。反重力另有辅助请求，未合并计数。

Codex 的独立线程接着执行下一轮，保留原生历史。Claude Code 使用未持久化的无工具流，受最近 20 组问答范围约束。反重力在客户端支持时恢复受管 ACP 临时会话。临时线程无法任意回到较早的回答。回到旧卡、移除历史附件或原生续接不可用时，输入卡提示另开分支，清单中的附件将重新提交。普通聊天和补充要求使用原有路由。

[工具步骤与续接边界](../apps/desktop/docs/release-0.10.88.md) · [Codex 原生侧聊](https://learn.chatgpt.com/docs/developer-commands?surface=cli#start-a-side-chat-with-side) · [回归用例](../test/v01088-side-sessions.test.mjs)

## 三个引擎怎样执行

| 操作 | Codex | Claude Code | Antigravity |
| --- | --- | --- | --- |
| 交给主会话 | App Server 的 thread/start 或 thread/resume，加 turn/start | stream-json 双向通信，续接对应原生 session | ACP 的 session/new 或 resume、load，加 session/prompt |
| 多路插问 | 独立临时线程首次优先 thread/fork，继续时 turn/start | 临时 --resume 和 --fork-session，禁用会话持久化。按照原生 /btw 的无工具语义 | 受管历史可用时 session/fork，有效临时记录可用时 session/resume 或 session/load |
| 连续追加 | 活动轮次 ID 配合 turn/steer，目标轮次交接时先暂存 | 在活动进程写入原文并指定下一条输入 | 再次发 session/prompt，跟踪最新一次请求直至完成 |
| 图片 | localImage，CLI 打开原件，部分格式由 CLI 转为 PNG | 原生 image 块，CLI 可转换部分格式 | 按当前 ACP 图像能力构造 image 块 |
| PDF | 提供原件路径，查看页面需要可用工具 | 已核验的主人私聊使用 document 原件块 | ACP 声明 embeddedContext 时交 PDF 原件，否则交文件链接 |
| 音视频 | 当前模型明确声明支持 audio 时使用音频块，其余保留原件路径 | 原件路径，原生插问没有工具，需提供可用文字 | 声明 audio 时使用音频块，声明 embeddedContext 时使用视频资源块。其他情况保留原件链接 |
| Office 和代码 | 原件路径 | Office 二进制文件保留路径，符合条件的文本及代码由 Claude Code 决定是否展开原生引用 | 原件链接 |

已使用真实三种 CLI、合成数据和本地回环模拟上游验证各四个并行分支和连续 24 次追加。PDF、Ogg、MP4 按上述支持路径核对模拟上游字节。该结果不能推出线上无限并发、工具一定可用或模型一定看懂。分支隔离对话历史，仍可能共用工作区、凭据额度与文件。原生历史不可用时，飞桥提示本次是否使用近期文字回退。

### v0.10.90 的原生事件和权限

| 情形 | 采用的原生信号 | 飞桥的处理 |
| --- | --- | --- |
| Antigravity 选择模型 | 目录选项、当前值和已公布的完整 ID | 空列表伴随模型选择错误时，在同一会话尝试恢复一次。正常鉴权、额度和已知目录的错误直接报告 |
| Antigravity 插问 | ACP 的 `session/request_permission` 和 `allow_once` | 保留安全读取判定。其他可审批操作转给原私聊主人，仅答复当前请求。临时进程不传全局跳过审批参数 |
| Codex 对话和插问 | 沙箱类型、线程实际配置、`willRetry` 和终态 | 受限线程的轮次沿用已有沙箱。重试由 CLI 执行。中断或失败时保留部分输出并提示未完成 |
| Claude Code 插问 | 原生 `/btw` 无工具 | 可使用已有上下文，保持无工具。普通请求中的鉴权、额度和渠道模型错误按实际引擎提示 |

本机回环验证包括 Codex CLI 0.179.0、Claude Code 2.1.355、Antigravity CLI 1.6.1。外部服务使用模拟响应，插问的命令调用由实际 ACP 进程执行。Windows 隔离测试中，申请 `workspace-write` 时 Codex 有时返回 `readOnly`。插问会说明本轮只读，继续使用原生返回的权限。核对[Codex App Server](https://developers.openai.com/codex/app-server/)、[Claude Code 插问](https://code.claude.com/docs/en/interactive-mode#side-questions-with-btw)和[Antigravity 权限](https://antigravity.google/docs/learn/permissions-and-unattended-runs/)时，应继续以当前接入的 CLI 版本为准。

<a name="attachment-evidence"></a>

## 附件接入差异与回归样本

### v0.10.89 的原生输入对照

飞桥先核对材料的所有者、来源、文件状态和格式。普通对话、补充要求、独立插问和计划使用相应 CLI 的同一套文件传递规则。只有可续接的下一轮才省略旧附件，另开分支时会按清单重新提交。飞桥不向提示词附加 PDF 文字层、Office 单元格或备注、文本及代码的正文。读取和理解由原生引擎及其已有工具完成。

在 Windows 使用 65 份测试样本。同文件分别组装原生对照输入、旧版和新版飞桥输入，经真实 CLI 发往本机模拟服务。每个引擎的四种模式各测一批 65 份。表中按单批计数，每份只归入一种主要方式，媒体附带的路径不重复计数。原生引用列统计本次在请求中找到正文标记的样本。使用本机模拟响应，不代表外部渠道实收、模型理解或所有同后缀文件都能读取。

| 本机 CLI 和模型 | 原件字节一致 | CLI 转换 | 原生引用已展开 | 仅路径或文件链接 |
| --- | ---: | ---: | ---: | ---: |
| Codex 0.179.0，gpt-6.3-astra | 9 | 2 | 0 | 54 |
| Claude Code 2.1.355，claude-sonnet-4-6 | 5 | 5 | 21 | 34 |
| Antigravity 1.6.1，Gemini API 模式 | 29 | 0 | 0 | 36 |

| 样本 | 原生传递结果 |
| --- | --- |
| JPEG、PNG、WebP | 三个 CLI 都保留本批原始字节 |
| GIF、BMP | Codex 转 PNG。Claude 保留本批 GIF，BMP 转 PNG。反重力保留两者。动图帧数和动画语义另验 |
| AVIF、HEIC、HEIF、RGB TIFF | Codex 提供路径。Claude CLI 转 PNG。反重力保留本批原始字节。其他 TIFF 色彩模型不据此推断 |
| SVG、非 RGB TIFF、ICO、PPM、TGA | 反重力传递 SVG。其余按路径处理。实验性输入能到回环接口，仍需核实渠道是否声明支持 |
| PDF | Claude 原件，反重力在声明嵌入能力时传原件，Codex 当前协议提供路径 |
| DOC、DOCX、XLS、XLSX、PPT、PPTX、ZIP、RAR、7Z | 本批均为路径或文件链接。直接给 ACP 构造 Office 资源也未在主请求中观察到原件字节 |
| WAV、MP3、M4A、Ogg、Ogg Opus、纯音频 WebM | Codex 在本轮模型目录声明支持 audio 时发送原件，0.179.0 单段超过 50 MiB 时保留路径。反重力按 audio 能力发送原件。Claude 保留路径 |
| FLAC、AAC、AIFF | 反重力本批传递 FLAC、AAC。AIFF 只保留路径 |
| MP4、M4V、MOV、WebM 视频、AVI、MKV、3GP、MPEG、WMV、FLV | 反重力声明嵌入能力时传递原件。其余保留路径 |
| UTF-8 文本及源码 | 21 份含 TXT、CSV、Markdown、JSON、XML、C++、Python、Java、MATLAB、C#、JS、TS、无后缀文本、TOML、YAML、SQL、日志、TSV、TeX、HTML、Notebook。Claude 可按原生文件提及设置展开，其他引擎保留路径或链接 |
| 带 BOM 的 UTF-16 样本 | 仅原件路径或链接，不替用户转换编码 |

**复核条件。** Codex 的图文模型另测音频仅路径。Claude 同时发送图片、PDF 和代码时，将授权的文件引用放在图片之后，并核对最终输入标记。仅文本形式的 `@`、伪造对象、已变更文件都不能取得这项授权。原生斜杠命令仍放末尾。文件提及被禁用时不强开。反重力逐次确认 ACP 能力、容器和音视频轨道。

测试入口为 `node --test test/v01084-materials.test.mjs test/v01085-mode-matrix.test.mjs test/v01087-native-attachments.test.mjs test/v01088-side-sessions.test.mjs`。仓库内回归覆盖文件路由和原生消息构造。外部 CLI 升级时，还需按照[核验流程](audit-and-upgrade-checklist.md#attachment-delivery)重新实测原生请求。

接口参考见 [Codex 同版输入定义](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/src/protocol/v2/turn.rs#L463-L498)、[Claude Code 文件引用](https://code.claude.com/docs/en/common-workflows) 和 [ACP 内容类型](https://agentclientprotocol.com/protocol/content)。

## 42 个飞桥命令名称

**原生** 表示飞桥直接调用对应协议。**适配** 表示借助原生能力、缓存或本地状态组织操作。**本地** 表示由飞桥管理。**转交** 表示飞桥不消费这个命令，按原有消息通道发送。**提示** 表示当前适配入口没有对应操作并会告知用户。

| 命令 | Codex | Claude Code | Antigravity | 范围与差别 |
| --- | --- | --- | --- | --- |
| `/actions` | 本地 | 本地 | 本地 | 打开操作卡，不切会话。 |
| `/approve` | 转交 | 适配 | 适配 | Claude 和 ACP 核对待审批请求码。Codex 此入口没有飞桥审批指令。 |
| `/branch` | 适配 | 适配 | 适配 | 同 /fork，创建可切换的独立会话。 |
| `/btw` | 适配 | 适配 | 适配 | 独立请求，不写入主对话。可以同时提交多条，每条独立计费。 |
| `/clearqueue` | 本地 | 本地 | 本地 | 清等待项与未提交的补充，不撤销已受理的原生操作。 |
| `/clearqueueall` | 本地 | 本地 | 本地 | 清除当前 Bot 各聊天的等待项，保留执行中的主任务。 |
| `/compact` | 原生 | 原生 | 转交 | Codex 仅 threadId。Claude 支持保留重点。反重力由 ACP 处理。 |
| `/confirm` | 本地 | 本地 | 本地 | 复验目标、权限与预览快照后再执行确认操作。 |
| `/context` | 适配 | 适配 | 适配 | 依据会话和原生用量给出上下文状态。 |
| `/cron` | 本地 | 本地 | 本地 | 飞桥调度。派发时重验归属、所选文件和任务状态。 |
| `/del` | 本地 | 本地 | 本地 | 同 /delete。 |
| `/delete` | 本地 | 本地 | 本地 | 预览飞桥会话和关联历史，另行确认。受保护的父子关系不能破坏。 |
| `/deny` | 转交 | 适配 | 适配 | 对已存在的工具审批请求拒绝本次调用。 |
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
| `/plan` | 适配 | 适配 | 适配 | 只规划当前请求。修改或确认继续用原计划标识。 |
| `/provider` | 本地 | 本地 | 本地 | 飞桥管理渠道和账号选择。受管会话在切换时检查兼容性。 |
| `/queue` | 本地 | 本地 | 本地 | 查看主任务排队与暂存资料。 |
| `/recap` | 适配 | 适配 | 适配 | Codex 读取近期原生片段生成摘要，Claude 优先原生回顾，反重力使用飞桥近期文字。 |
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

Antigravity 使用 [ACP 接入](https://antigravity.google/docs/cli/acp/) 的 available_commands_update 和 [内容块协议](https://agentclientprotocol.com/protocol/content)。会话初始化同时报告 resume、close、load、list、additionalDirectories、fork 与图像、音频、内嵌上下文支持。能力声明只作为请求构造依据。

### Codex CLI 0.179.0

本次取样 72 个名称。飞桥识别其中 17 个同名入口，55 个交给引擎输入路径。

- 飞桥识别 `/model`、`/review`、`/rename`、`/new`、`/delete`、`/resume`、`/fork`、`/compact`、`/recap`、`/plan`、`/goal`、`/side`、`/btw`、`/diff`、`/status`、`/usage`、`/stop`
- 原样转交 `/presets`、`/daybreak`、`/ide`、`/permissions`、`/keymap`、`/vim`、`/setup-default-sandbox`、`/experimental`、`/approve`、`/memories`、`/skills`、`/import`、`/hooks`、`/archive`、`/worktree`、`/app`、`/init`、`/config`、`/voice`、`/persistent`、`/agents`、`/dot`、`/copy`、`/export`、`/raw`、`/tui`、`/mention`、`/daemon`、`/rc`、`/remote`、`/warnings`、`/cd`、`/pwd`、`/cwd`、`/debug-config`、`/title`、`/statusline`、`/theme`、`/pets`、`/pet`、`/mcp`、`/apps`、`/plugins`、`/logout`、`/quit`、`/exit`、`/feedback`、`/rollout`、`/ps`、`/clean`、`/clear`、`/test-approval`、`/subagents`、`/debug-m-drop`、`/debug-m-update`

### Claude Code 2.1.352

本次取样 44 个名称。飞桥识别其中 7 个同名入口，37 个交给引擎输入路径。

- 飞桥识别 `/compact`、`/context`、`/effort`、`/model`、`/recap`、`/rename`、`/usage`
- 原样转交 `/__remote-workflow`、`/agents`、`/auto-mode-setup`、`/autocompact`、`/batch`、`/claude-api`、`/clear`、`/code-review`、`/color`、`/config`、`/dataviz`、`/debug`、`/deep-research`、`/doctor`、`/fast`、`/fewer-permission-prompts`、`/focus`、`/goal`、`/heapdump`、`/init`、`/insights`、`/list-agents`、`/loop`、`/mcp`、`/output-style`、`/plugin-authoring`、`/reload-plugins`、`/reload-skills`、`/run`、`/run-skill-generator`、`/security-review`、`/simplify`、`/team-onboarding`、`/update-config`、`/verify`、`/workflow-authoring`、`/workflow-launch-exec`

### Antigravity 1.6.1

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
| 原生长输入 | agy 1.6.1 在既有回环样本中出现接近 192000 UTF-8 字节的截断 | 飞桥提交全文并提醒检查末尾。该观察不构成所有上游的通用上限。 |
| 转发卡片 | 经核验的主人私聊不再在第 25 张图停止收集。其他来源保留 24 张保护。解析外部卡片仍有结构深度和节点数保护 | 不执行转发按钮。仅有图片即等待输入，转发正文仅作参考。超出解析范围不能宣称完整读取。 |
| 显示与历史适配 | 6000 字仅用于回答分段。跨渠道时的本地上下文承接摘要默认最多选 40 条、总预算 24000 字符、每条 2400 字符 | 历史摘要和本轮输入分开。跨账号或跨渠道切换不自动转交全部历史。详见[上下文承接代码](../src/providers/context-handoff.mjs)。 |
| 模型与渠道 | 输入窗口、模型能力、并发配额、限流、CLI 版本和服务可用性 | 由实际回执判断。发出了消息、CLI 接收、上游接收、模型成功理解分别核实，不能静默裁切或将请求失败当作成功。 |
| 本地传输 | 需要 Base64 的协议要在 Node 中构造单条 JSON，受运行时单字符串容量与可用内存约束 | 编码前核对二进制总量，超过可构造范围时提示未提交。不会把一次用户操作自动拆成多轮计费请求。 |
| 本地交互和安全 | 底部无标记回复对应一处输入。每聊天保留一份当前方案。输入窗口 10 分钟，普通暂存和回答入口 30 分钟 | 已提交的插问分别运行。有效期只管理临时关联。保护群聊、审批、撤回、单写者、跨账号隔离及危险操作确认。 |
| 现有设置 | 显式配置的张数、字节、暂存和无进展超时仍生效。未核验来源和群聊沿用原有容量保护 | 这些是本地设置，不代表引擎上限。详见[配置与安全](configuration-and-security.md)。 |
| 飞桥自有功能 | 普通任务队列保持按会话写入。定时调度保留频率和任务数量保护，变化预览有快照预算，历史回退使用近期文字 | 本地队列不限制独立插问。遇到部分差异要告知范围。未实测的交互式终端功能、线上渠道及平台组合保留为未验证。 |

## 复查入口

[命令解析](../src/commands/parser.mjs) · [独立请求](../src/commands/task-interactions.mjs) · [上传身份和编码](../src/attachments/native-upload.mjs) · [三引擎九入口回归](../test/v01085-mode-matrix.test.mjs) · [L0–L5 规范](audit-and-upgrade-checklist.md#core-principles)
