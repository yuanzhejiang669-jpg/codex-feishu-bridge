# 故障排查

排查前先确认 Bot 当前由 **桌面客户端** 还是 **旧脚本模式** 管理。严禁对同一个 Bot 同时启用两套守护/恢复机制。

## 客户端打不开或主窗口消失

1. 从系统开始菜单、桌面快捷方式或应用程序列表重新启动 **Codex Feishu Bridge**。
2. 检查系统托盘图标：默认启用“关闭主窗口时最小化到托盘”，点关闭窗口不会退出后台 Bot。
3. 在任务管理器 / 进程列表中确认是否已有主进程存活；不要用临时命令行窗口直接替代正常安装包启动。
4. Linux（Ubuntu）若启动时报安全存储不可用，请确认桌面会话已解锁 GNOME Keyring / Secret Service（客户端拒绝回退到明文存储）。

## Bot 离线或发消息没有反应

打开 **Bot 中心** 逐项排查：

- 确认目标 Bot 状态为 **在线**，且无飞书认证、CLI 运行时或渠道配置告警。
- 检查 **运行中任务** 计数：同一 Bot 的并发默认为串行队列，前一个任务仍在执行时新消息会自动排队；可发送 `/queue` 查看队列或 `/steer <补充内容>` 追加说明。
- 点击 Bot 右侧 **详情** 执行就绪检查，核对飞书 Profile、权限预设、对应引擎 CLI 版本与工作空间目录是否可用。
- 若无活动任务，可执行 **重启全部空闲** 或单 Bot 重启；强制停止会中断当前任务，仅在确认需要中止时使用。

## 长任务卡顿、静默等待或意外中止

- **三引擎统一空闲超时**：在 **系统与诊断 -> 空闲无进展自动中止（三引擎通用）** 查看当前阈值（默认 `60` 分钟，可选 `120` / `240` 分钟或 `关闭`）。单轮总耗时不设上限，只有连续无任何流式进展超过该时长才会触发中止；修改后会自动滚动重载空闲 Bot。
- **Claude 上游静默提醒**：当 Claude Code 上游连续超过 3 分钟未返回新流式事件时，飞书卡片会展示 `状态提示：上游已静默等待 ...`，这**不是报错也不会强制杀死任务**，表示正在等待模型长思考或上游响应；如需主动放弃可发 `/stop`。
- **区分为何中止**：卡片报 `USER_STOP` 表示用户手动发送了 `/stop`；报 `CLAUDE_IDLE_TIMEOUT` / `CLAUDE_UPSTREAM_TIMEOUT` 等超时错误表示命中空闲看门狗或上游超时，可先检查渠道网关稳定性或调大空闲阈值。

## 渠道与账号不可用（渠道与账号页）

1. 在 **渠道与账号** 切换到对应引擎标签（Codex / Claude Code / Antigravity），确认凭据状态显示可用。
2. 编辑渠道并点击拉取实时模型列表与连通性测试，确认目标模型 ID 在当前渠道真实可用（不要只测试域名连通）。
3. 核对协议匹配：
   - **Codex**：Responses API 直连；纯 Chat Completions 接口需经内置本机回环协议代理（`mimo2codex`）桥接。
   - **Claude Code**：需兼容 Anthropic Messages API 及 `/v1/models`。
   - **Antigravity**：第三方渠道需兼容原生 Gemini `GenerateContent` 流式接口，OpenAI/Anthropic 协议不能替代。
4. 检查会话级覆盖：若某会话曾手动执行过 `/provider <id>` 或 `/model <id>`，会覆盖 Bot 默认配置；可发送 `/provider clear` 或 `/model clear` 恢复默认。
5. 修改密钥或切换渠道后，空闲 Bot 会自动滚动重载生效；正在跑任务的 Bot 会在本轮结束后自动切入新凭据。

## Windows 下 Codex 报 `node_repl` 启动错误

Windows Store 版 `OpenAI.Codex` 更新或权限异常时，偶发 `node_repl` 模块缺失或无法启动。当前客户端已内置 `windows-store-codex` 自愈服务，会在客户端启动及受管 Codex Bot 拉起时自动检测并修复；如仍失败，请在 **总览** 检查 Codex CLI 版本，或执行 `npm i -g @openai/codex@latest` 切换/升级到最新 CLI。

## 工具链与 MCP 异常（工具与技能页）

1. 打开 **工具与技能 -> 统一健康矩阵**，点击 **运行最小无副作用探针**，定位具体故障引擎与报错明细（“已配置”仅代表配置文件存在，探针会实测端口与入口可达性）。
2. 检查浏览器 MCP 分工：
   - 需要复用已登录 Microsoft Edge 身份的操作使用 `codex_browser_control`（依赖 Edge 扩展桥 `127.0.0.1:18795`）。
   - 反检测自动化使用 `cloakbrowser`（桌面端已按 Bot 实例自动隔离 `PLAYWRIGHT_MCP_USER_DATA_DIR`，无需手工改全局目录）。
3. 迁移 Codex 的 MCP / Skills 到 Claude 或 Antigravity 后，新配置在**下一轮对话**生效；若依赖宿主环境变量或新增第三方工具，请先确认对应环境变量在目标运行环境可见并重启空闲 Bot。

## 跨 Bot 共享会话看不到或提示无权操作

- 确认目标会话与当前 Bot 属于同一引擎（Codex 同 Codex Home、Claude 共享目录、Antigravity 共享目录），且未因 `/delete` + `/confirm delete` 被清理。
- 打开 **系统与诊断 -> 主用户飞书 Union ID / Open ID**，确认自动绑定或手动填写的是 `on_` 开头的飞书跨应用 Union ID（不要误填单应用 `ou_` Open ID 导致跨 Bot 归属不一致）。
- 若提示“会话正被另一台 Bot 占用”，说明该会话仍持有活跃租约，待原 Bot 本轮结束或发 `/stop` 释放后再切换。

## 批量创建 / 扫码队列卡住

打开顶部 **+ 新建 Bot -> 当前队列** 查看每一项状态（等待扫码、等待权限确认、本地保存失败等）。二维码过期时在当前队列项重新生成即可，不要重复扫旧截图；队列中单个 Bot 失败不会影响已完成的项，且队列文件不保存任何 App Secret 或 API Key。

## 应用内更新一直暂停等待

- 客户端检测到仍有活动任务时会自动暂停安装，避免中断在途对话。等任务全部结束后，在 **系统与诊断** 点击 **安装并重启** 即可，升级完成后自动恢复原本在线的受管 Bot。
- Ubuntu 端点击安装后会弹出系统 PolicyKit 管理员授权框，完成授权即可覆盖升级 `.deb` 包。
- macOS 未签名测试包暂不支持应用内自动安装，请前往 Releases 下载新包手动替换。

## 飞书直连加速未生效或校验失败

- 打开 **Bot 中心 -> 详情 -> 配置与授权 -> 飞书直连加速**，确认状态已显示为启用（对应本地加密文件 `<dataRoot>\managed-bots\<bot>\lark-secret.bin`）。
- 保存前客户端会在线请求飞书 `tenant_access_token` 校验 `App ID` 与 `App Secret` 是否匹配：若提示校验失败，请前往飞书开放平台「凭证与基础信息」核对并复制当前 `App Secret`（切勿误点重置按钮）。
- 若保存时该 Bot 正在执行任务，客户端会自动将其加入空闲重载队列，并在当前任务结束后由后台定时器自动重启生效；也可在任务结束后手动点「安全重启」（重启完成后待重载提示会自动销账）。
- 未配置直连密钥的 Bot 会自动无缝走 `lark-cli`，不会影响基本收发，但卡片按钮与流式刷新延迟会明显高于直连模式。

## 终态回复卡片折叠步骤与完整报错查看

- 为避免中间重试的探索命令刷屏，普通回复完成后仅在底部保留 1 条蓝色折叠栏（`N 个步骤已完成`），展开默认展示最近 20 条调用明细，不再自动展开多张红色报错卡片。
- 需要查看完整工具标准输出或报错堆栈时，在桌面端 **Bot 中心 -> 详情 -> 实时日志** 查看，或直接查阅 `%LOCALAPPDATA%\CodexFeishuBridge\instances\<bot>\logs\` 下的本机日志文件。

## 旧脚本部署诊断（仅兼容模式）

读取 PID 并核验进程：

```powershell
Get-Content "$env:LOCALAPPDATA\CodexFeishuBridge\instances\<bot>\state\bridge.pid"
Get-Process -Id <pid>
```

查看运行日志与综合诊断：

```powershell
Get-Content "$env:LOCALAPPDATA\CodexFeishuBridge\instances\<bot>\logs\codex-feishu-bridge.log" -Tail 120
npm run doctor
```

若旧网页控制面板未显示新增脚本实例，请确认实例已写入 `bridge.instances.local.json`（公开的 `bridge.instances.json` 仅为示例）。
