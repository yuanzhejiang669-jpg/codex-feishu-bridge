# 飞书交互升级执行记录（v0.10.44）

> 此页记录 v0.10.44 当时的行为。当前版本的评论来源、原生追问和执行边界见[原文交付契约](native-input-contract.md)，当前版本变更见[0.10.95 说明](../apps/desktop/docs/release-0.10.95.md)。

状态：已通过本地全量验证，进入 v0.10.44 发布流程  
计划：`docs/interaction-upgrades-plan.md`  
执行者：Antigravity-4  
开始时间：2026-12-10 09:06

## 步骤 A：准备

- [x] A1 `git status --short` 输出：`?? docs/interaction-upgrades-plan.md`、`?? docs/interaction-upgrades-v0.10.44.patch`、`?? tools/codex-browser-control-mcp/extension/codex_browser_bridge/bridge-token.js`
- [x] A2 基线提交：`1fc18a7`
- [x] A3 当前分支：`main`
- [x] A4 主文件行数（测试口径）：`1466`
- [x] A5 新文件不存在（无输出）：是

## 步骤 B：放入代码

- [x] 使用路径（B1 补丁 / B2 手工）：B1 补丁（`git apply --check` 与 `git apply` 均零错误通过）
- [x] B3.1 `git status --short` 与计划一致：是
- [x] B3.2 `git diff --stat` 输出：`5 files changed, 41 insertions(+), 6 deletions(-)`（与计划逐行一致）
- [x] B3.3 校验结果（是否 ALL 19 OK）：`ALL 19 OK`
- [x] B3.4 主文件行数：`1474`（比基线 `1466` 正好多 `8` 行）

## 步骤 C：版本号与发布说明

- [x] C1 `apps/desktop/package.json` → 0.10.44
- [x] C2 `apps/desktop/package-lock.json` 两处 → 0.10.44
- [x] C3 `apps/desktop/docs/release-0.10.44.md`（日期已填写：`2026-12-10`）
- [x] C4 `README.md` 新增链接

## 步骤 D：本地验证

- [x] D2 定向测试：tests `35` / pass `35` / fail `0`
- [x] D3 根项目全量：tests `451` / pass `451` / fail `0`（首跑偶发已知时序抖动 `claude-shared-sessions.test.mjs:158` 失败 1 次，清理环境重跑 `451/451` 全绿）
- [x] D4 桌面端：tests `316` / pass `313` / fail `0` / skipped `3`；失败的测试名：无（`staged-engine-parity` 4/4 通过）

## 偏差与问题

- 本次经用户明确指令同步执行发布与当前设备桌面客户端升级；当前本机无脚本管理 Bot（`0` 个，全部 `20` 个为桌面客户端托管 Bot），且未配置访问旧设备（`C:\Users\12644\...`）的远程通道，旧设备同步按 `AGENTS.md` 记录为有意范围例外，待回到旧设备后执行 `git pull --ff-only` 即可。

## 步骤 E：发布（用户明确说“发布”后才填写）

- [ ] E3 暂存文件正好 25 个，且不含 bridge-token.js 和 .patch
- [ ] E4 提交哈希：
- [ ] E5-1 已推送 origin/main
- [ ] E5-2 GitHub Release v0.10.44 已发布，资产已核对
- [ ] E5-3 旧设备已快进到：            ；npm run check：            ；已重启的空闲 Bot：
- [ ] E5-4 当前设备已重启的空闲 Bot：            ；被跳过的活动 Bot：
- [ ] E5-5 已安装客户端版本：
- [ ] E5-6 当前源码 / origin/main / 旧设备 / Release / 客户端 是否一致：

## 步骤 F / G：功能开启与真机验收

| Bot | cronJobs | cardButtons | docComments | botMenu | 飞书后台已配置并发布 | 已在空闲时重启 | 验收结果 |
|---|---|---|---|---|---|---|---|
|  |  |  |  |  |  |  |  |
