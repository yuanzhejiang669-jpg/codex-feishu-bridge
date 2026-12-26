# 桌面客户端与高级控制

## 本地源码中的状态恢复

配置抽屉在进度更新时保留尚未保存的普通字段、选项和焦点。敏感字段不进入跨组件的草稿缓存。保存失败后可继续编辑。查看日志时保持阅读位置，原来位于末尾时才跟随滚动。

某个账号、创建队列或渠道无法读取时，受影响组件会报告来源。不要用空白页面覆盖已有配置。对失效的预览或停机确认先重新核对。下载成功后若下一次检查更新失败，仍保留已经下载的版本信息，安装前仍须通过升级检查。

调试入口及核验范围见[本地修订记录](native-reliability-update.md)。

本地工作区的新行为见[渠道与恢复名单](troubleshooting.md#桌面渠道与恢复名单)。模型探测保留所选账号，切换渠道后不会用上一渠道的迟到回复替换选择。日志刷新保持筛选输入与光标。确认全局渠道变更前请查看完整影响范围。

桌面客户端（统一三引擎控制台）是推荐的本机管理入口。它将 **Codex CLI**、**Claude Code** 与 **Antigravity** 三引擎的 Bot 管理、账号与渠道凭据、跨引擎 MCP / Skills、批量创建队列、空闲超时策略与应用内更新整合在同一个应用里，无需长期保持命令行窗口或单独启动网页服务。

![桌面客户端总览](assets/desktop/overview.png)

## 五个主视图与统一创建向导

- **总览**：集中查看三引擎 CLI 运行时版本、受管 Bot 在线数、活动任务、权限配置状态、MCP 健康计数与实时告警诊断（自动区分重载失败待重试、忙碌等待空闲重载与后台待应用配置）。
- **Bot 中心**：按引擎（Codex / Claude / Antigravity）与状态筛选受管 Bot，支持启停、接管旧脚本 Bot、进入详情抽屉修改配置或开启「**飞书直连加速**」（校验并加密保存 `App Secret`），以及对空闲 Bot 执行安全滚动重启（避开活动任务，并在启停/重启/删除后自动清理待重载队列）。
- **渠道与账号**：按引擎分标签管理 OpenAI 官方多账号池、本机协议转换代理（`mimo2codex`）、Codex 配置空间、Claude Code 渠道与 OAuth 账号、Antigravity 官方登录快照与原生 Gemini API 渠道。
- **工具与技能**：展示跨引擎 MCP 统一健康矩阵与最小无副作用探针，支持直接编辑 Codex / Claude / Antigravity 工具库、选择性迁移 MCP 与 Skills，并在 **Android 手机控制** 标签页中管理无线 ADB 配对、端点自动重连与三引擎一键注册。
- **系统与诊断**：管理客户端版本与应用内更新、开机后台启动、关闭到托盘、托盘隐藏 3 分钟后释放界面进程（省内存开关）、安全缓存扫描与清理、三引擎统一**空闲无进展自动中止**时长、主用户飞书 Union ID 归属边界、目录路径与受管隔离空间。

0.10.95 默认保留 CLI 权限、模型和思考设置。旧 Bot 存在的显式配置继续生效。下拉目录来自当次渠道或标为参考的候选值。保存成功只表示本地选择已记录。实际受理和执行效果按[原生回执](native-capability-matrix.md)核对。
- **+ 新建 Bot（右上角统一创建向导）**：在模态向导中统一支持三引擎**单个创建**、**批量空间工厂 (1-16)** 与**当前队列**管理。

![Bot 中心](assets/desktop/bots.png)

## 运行与接管方式

安装后从开始菜单、桌面图标或系统应用程序目录启动即可。开启“关闭主窗口时最小化到托盘”后，关闭窗口不会停止后台受管 Bot；右键托盘选择 **退出客户端** 会检测活动任务并保护确认后再统一优雅关闭所有受管 Bot（同时保留 **仅退出界面** 选项供按需后台常驻），下次冷启动自动并行恢复已开启 `autoStart` 的 Bot。

客户端数据目录与旧脚本 runtime 严格隔离。接管旧脚本 Bot 时，客户端会先核查是否存在活动任务，确认安全后再停用旧 watchdog 并转入客户端统一管理。

## 应用内更新

**系统与诊断**页支持从 GitHub Releases 检查稳定发行版并后台下载：

- **Windows**：无活动任务时自动安装并恢复升级前在线的受管 Bot。
- **Ubuntu（x64 `.deb`）**：通过 SHA-256 校验及 PolicyKit 管理员授权完成覆盖升级并恢复在线 Bot。
- **macOS**：未签名测试包暂不支持应用内自动安装，需下载新版手动替换。

![系统与诊断](assets/desktop/system.png)

## 高级网页控制面板（旧脚本兼容层）

仓库仍保留旧网页控制面板，仅用于源码开发、底层诊断和维护历史脚本部署：

```powershell
npm install
npm run panel
```

默认监听地址：

```text
http://127.0.0.1:8320/
```

也可运行 `start-control-panel.ps1`。旧网页控制面板读取 `bridge.instances.local.json` 和旧 runtime，不等同于桌面客户端的数据层；普通安装用户无需同时运行两套管理界面。

旧配置加载顺序：

1. `CODEX_FEISHU_INSTANCES_CONFIG` 指向的文件
2. 仓库根目录 `bridge.instances.local.json`
3. 仓库根目录 `bridge.instances.json`
4. 内置 fallback

## 单 Bot 脚本模式（旧脚本兼容）

仅在维护旧脚本部署或调试源码时直接启动：

```powershell
powershell.exe -NoProfile -File .\start-codex-feishu-bridge.ps1 `
  -Name codex-assistant-1 `
  -LarkProfile codex-assistant-1 `
  -Workspace "$env:USERPROFILE\Documents\Codex\workspaces\feishu-bridge-codex-assistant-1" `
  -CodexHome "$env:USERPROFILE\.codex"
```

停止：

```powershell
powershell.exe -NoProfile -File .\stop-codex-feishu-bridge.ps1 -Name codex-assistant-1
```

脚本模式可安装 Windows 计划任务 watchdog，但严禁与同一个 Bot 的桌面客户端管理同时启用。

## 安全边界

客户端与网页控制面板只管理本机文件与进程，不会删除飞书聊天记录，也不会自动删除飞书开放平台中的应用。删除 Bot、渠道或隔离空间前均会生成影响预览，并检查活动任务、路径边界与二次确认。
