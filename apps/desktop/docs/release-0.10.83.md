# 飞桥 v0.10.83 · 持续目标实时刷新、独立请求诊断与 Antigravity 规划修复

## Codex `/goal` 持续推进不再提前结卡

修复了 `/goal` 启动时旧恢复快照导致卡片在约 1 秒内提前脱离、误清 `active-runs.json` 的问题。现在 `/goal` 接入统一运行卡片与心跳刷新，持续展示当前推进阶段、计划步骤、工具执行状态与累计耗时，直到最后一个回合真正收尾才结束并释放活跃记录。

## 独立请求明确失败归因与原生回顾进度

- **失败分类与诊断编号**：`/btw`、`/plan`、`/recap`、`/review`、`/explain` 失败时按原因区分鉴权、权限拒绝、额度不足、限流、超时、网络中断、附件失效等，不再统一提示“请检查模型、登录和额度后重试”，同时附带最后阶段与诊断编号便于核对本机日志。
- **进度回顾对齐原生**：Codex `/recap` 优先读取原生近期对话并由临时只读会话生成结构化摘要与下一步；Claude 在同渠道且存在原生记录时，在非持久化分支分发原生 `/recap`。

## Antigravity `/plan`（与 `/btw`）只读查阅不再被整轮取消

- 修复了 Antigravity `/plan` 使用临时只读代理 `feibridge-reader` 时，读取工作区外文件因 `onPermission` 固定返回拒绝而触发 ACP `CancelCascadeInvocation` 导致整轮返回空文本失败的问题。
- 在主人私聊且当前 Bot 权限为 `always-proceed` 或 `auto` 时，仅对安全的 `read_file` / `search_web` 请求自动放行，严格拦截常见敏感凭据路径（如 `.env`、`lark-secret.bin`、`auth.json`、`.ssh` 等）以及 `edit`、`delete`、`move`、`execute`、`switch_mode` 类操作；触发受限工具或权限被拒时返回明确的权限拒绝诊断，不再静默归入未知错误。

## 卡片更新与事件监听稳定性改进

- **长任务卡片 `300308` 指数退避**：流式刷新遇到飞书 `300308` 等瞬时服务端错误时按 1s–30s 指数退避，成功即重置，避免高频重试冲击接口；显式终态 `flush()` / `close()` 不受流式退避阻塞。
- **主事件消费者重启冲突短暂重试与日志降噪**：重启窗口遇到旧远程事件总线尚未释放（`another event bus is already connected`）时先做有限退避重试（默认 3 次：5s / 10s / 20s），超时仍冲突才退出交由守护恢复；`lark-cli` 正常启动横幅记为 `INFO`，`/delete` 与 `/confirm` 常规业务校验提示降级为 `WARN`，不再刷屏 `ERROR` 堆栈。

## 验证范围

- 自动化检验覆盖全量引擎测试（`npm run check`，810 项全通，含 `v01083-goal.test.mjs`、`v01083-recap.test.mjs`、`v01083-antigravity-and-stability.test.mjs`）、桌面端测试（`apps/desktop` 381 项通过、0 失败）、`smoke:app-server`、`smoke:app-server-pool`、`smoke:formulas`，以及隔离环境下的真实 `agy.exe` `/plan` 跨目录只读端到端验证。
- 本版本保留[清单提前点击与回执核对](release-0.10.82.md)、[直连更新与附件失败提示](release-0.10.81.md)和[快速重试](release-0.10.80.md)。
