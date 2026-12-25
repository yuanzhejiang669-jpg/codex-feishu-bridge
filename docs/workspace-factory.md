# 工作空间与批量 Bot 工厂

0.10.95 中，旧脚本实例的接管预览逐一列出可接管、可排队和被阻断项。提交前核对目标名单，提交后按实际接管、排队、失败和跳过数反馈。清空批量创建队列与删除已创建 Bot 分开确认。移除全局渠道时也应核对受影响的隔离空间。

点击桌面客户端右上角 **+ 新建 Bot** 即可打开统一创建向导，支持 **Codex CLI**、**Claude Code** 与 **Antigravity** 三引擎的**单个创建**及 **批量空间工厂 (1-16)**。批量空间工厂将工作目录、隔离空间 / 独立 Home、渠道与模型默认配置、MCP / Skills 迁移与飞书扫码注册组织成可恢复的持久化队列。

![创建受管 Bot 与批量空间工厂](assets/desktop/workspaces.png)

## 推荐流程

1. 点击顶部 **+ 新建 Bot**，选择执行引擎（Codex / Claude Code / Antigravity），需要批量建号时切换到 **批量空间工厂 (1-16)** 标签。
2. 填写空间名称、标识前缀（slug）、起始序号、数量（1–16）以及隔离配置归属（Codex 支持共享全局 `~/.codex` 或创建独立隔离 Codex Home）。
3. 选择目标渠道。按当前 CLI 目录核对模型与推理档位，保留未设置与明确覆盖的区别。Claude 和反重力的模型及档位默认值受各自渠道约束。预览和批量创建不得擅自开启免审批或选定最高档。原生设置受已有账户、系统和组织策略约束。
4. 按需选择是否复制工作空间模板（如 `AGENTS.md`）以及要同步/迁移的 Skills 与 MCP。
5. 先点击 **预检路径** 确认目录归属与创建清单无冲突，再加入 **当前队列**。
6. 在 **当前队列** 中逐个 Bot 扫码注册飞书应用；队列保存每项进度，但**绝不保存** App Secret、Token 或 API Key。
7. 全部完成后在 **Bot 中心** 检查就绪状态并一键启动。

队列中的每一项都独立记录状态：单个 Bot 扫码超时或失败不会影响已完成项，重新生成二维码即可继续，取消操作也不会留下明文凭据残留。

## 引擎配置目录与会话归属

- **Codex 隔离空间**：同一垂类空间（如写作、研发、运维）的多个 Codex Bot 可共享同一个隔离 Codex Home（例如 `<codexHomeRoot>/<space-slug>`），共享该空间的渠道、模型、Skills、MCP 与会话库，同时保留各自独立的飞书身份、workspace 与运行日志。不同 Codex Home 的会话彼此隔离。
- **Claude Code**：每个 Bot 拥有独立 `<dataRoot>/claude-homes/<bot>` 与独立 workspace，但共享 `<dataRoot>/claude-tools` 工具库与 `<dataRoot>/claude-shared-sessions` 跨 Bot 会话目录。
- **Antigravity**：每个 Bot 拥有独立 workspace，共享 `<dataRoot>/antigravity-home`、`<dataRoot>/antigravity-tools` 与 `<dataRoot>/antigravity-shared-sessions` 跨 Bot 会话目录。

## MCP 与 Skills 迁移

批量创建后，随时可在 **工具与技能** 页查看跨引擎 MCP 统一健康矩阵，或将 Codex 的 MCP 与 Skills 选择性迁移到隔离 Codex Home、Claude（`claude-tools`）或 Antigravity（`antigravity-tools`）共享工具库。

![工具与技能](assets/desktop/capabilities.png)

迁移过程会自动校验并拦截内联明文凭据，保留环境变量引用，并对目标目录已有同名项做差异保护以避免静默覆盖。

## 渠道与默认模型

批量工厂引用的渠道均来自 **渠道与账号** 中已验证的渠道目录，真实密钥保存在系统安全凭据库（DPAPI / Keychain / Secret Service）中，不会写入队列文件。修改整个空间或引擎默认渠道时，客户端会避开在途任务并仅对空闲 Bot 执行安全滚动重载。

## 安全删除

在 **Bot 中心** 或 **系统与诊断 -> 受管隔离空间** 中删除单个 Bot 或整个空间前，客户端会展示受影响的 runtime、workspace、隔离空间及渠道引用；存在活动任务时会阻止删除。飞书开放平台后台的应用需由用户在飞书开发者后台自行清理。

## 旧网页工厂（兼容层）

仓库中的旧网页控制面板仍保留历史工作空间工厂，供旧脚本部署兼容使用；新安装用户直接在桌面客户端完成全部流程即可，无需启动 `npm run panel`。
