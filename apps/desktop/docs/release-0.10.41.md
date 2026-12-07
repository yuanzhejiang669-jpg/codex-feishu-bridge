# Codex Feishu Bridge Desktop v0.10.41 — 轻量收敛与完整退出

发布日期：2026-12-07

本版本在不改变既有三引擎功能与交互体验的前提下，完成桌面客户端的轻量收敛、安装包去重与完整生命周期闭环：

## 主要改进

1. **退出客户端干净收尾 + 活动任务保护弹窗**
   - 点击主窗口右上角 `×` 仍按“关闭到托盘”设置隐藏，后台 Bot 保持在线。
   - 右键托盘选择 **退出客户端** 时，桌面端会以受控并发（最多 6 路）优雅停止所有在线受管 Bot 并停止协议代理，不篡改各 Bot 的 `autoStart` 设置，彻底释放全部后台进程与内存。
   - 若检测到任意受管 Bot 仍有活跃任务，自动弹出原生确认框列出繁忙 Bot，默认选中 **取消退出**，并提供 **仅退出界面（保持后台 Bot 运行）** 与 **强制停止所有任务并退出** 选项。
   - 托盘菜单同步保留独立的 **仅退出界面（保持后台 Bot 运行）** 快捷项，应用内更新退出路径自动绕过退出确认弹窗。

2. **冷启动自启并发快速恢复**
   - 桌面端启动并完成更新恢复检查后，立即以并发度 `4` 并行拉起所有已开启 `autoStart` 的离线受管 Bot，再交由 `recoverySupervisor` 执行低频兜底，多 Bot 冷启动恢复时间从分钟级缩短至约 8~12 秒。

3. **Windows 三引擎统一无黑窗直接拉起（消除多余 `conhost.exe`）**
   - `supervisor.cjs` 将 Windows 下的 `codex` 与 `claude` 引擎统一至与 `antigravity` 一致的 `spawn(..., { detached: true, windowsHide: true })` 直接启动与 `bridge.stop` / `taskkill` 停止链路，不再经由 PowerShell 包装脚本间接创建隐藏控制台，彻底消除每个 Codex/Claude Bot 附带的 `conhost.exe` 进程。
   - 新增基于原生 `reg.exe query HKCU\Environment` 的快速用户环境变量补齐（覆盖 Provider `env_key` 与代理配置），并顺带修复直接启动链路中 `CODEX_FEISHU_CODEX_IDLE_TIMEOUT_MS` 覆盖用户设置的问题。
   - 仓库根目录的 `start-codex-feishu-bridge.ps1` / `stop-codex-feishu-bridge.ps1` 继续保留供旧脚本与命令行兼容使用。

4. **安装包去重（安装目录瘦身 ~138 MB）**
   - `apps/desktop/electron-builder.yml` 从 `app.asar` / `app.asar.unpacked` 中排除重复打包的 `node_modules/node` 与 `node_modules/@larksuite/cli`，仅保留 `resources/tools/` 下的单一运行时副本，并在 Windows/macOS/Linux 发布校验脚本中加入防回退断言。

5. **按需后台轮询、可选省内存模式与安全缓存清理**
   - `legacyAdoptionTimer`（15s）与 Provider 重载轮询（10s）改为仅在待处理队列非空时按需激活，队列清空后立即销毁定时器，实现空转零轮询。
   - **系统与诊断**新增可选开关 **托盘隐藏 3 分钟后释放界面进程（省内存）**（默认关闭，保持托盘秒开体验；开启后可释放约 150~250 MB 界面内存，点击托盘自动重建窗口）。
   - **系统与诊断**新增 **安全缓存维护** 卡片，严格按白名单扫描与清理更新安装包缓存及临时运行缓存，绝不触碰 Bot 配置、登录凭据、对话记录、工作区与浏览器数据。
