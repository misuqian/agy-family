# agy-family

**Google Antigravity 家庭组用量同步与成员分摊看板。**

> 以 `agy login --status` 返回的 AGY 账号为准。切号后请立即执行 `agy-family account check`，下一次同步更新看板。额度读取只执行 `agy usage`。客户端不读取 AGY 登录凭据，不安装 StatusLine，不调用 Cloud Code，也不改写 AGY 的运行参数。

## 上报与提醒

- 加入家庭组时自动安装 Stop 和 PreInvocation，退出最后一个家庭组时自动移除。可用 `agy-family hook status` 检查安装结果。
- **每次 Stop 立即统计**。本地读取 SQLite，更新 Token 数和参考费用。账号匹配时，在本地保存尚未上传的用量，便于合并和补传。此步骤无需查询官方剩余额度。
- **按批次上报**。首次 Stop、距上次批次满 **5 分钟**，或本地累计新增参考费用达到家庭组已知日预算的 **1%** 时，检查账号并发起同步。仅在账号匹配时执行 `agy usage`。1% 根据本地费用估算。
- 窗口内多次 Stop 会合并。比如 10:00 上报，10:02 又结束一轮且没有达到 1%，下一次 Stop 在 10:07，则 10:07 一起上报。没有新 Stop 时不会自动上传，可手动执行 `agy-family sync`。
- 管理页的“监控与静默同步间隔”默认 180 秒，可设 15–3600 秒，影响 `sync --watch`、普通 `sync --quiet` 和看板在线状态判定。Stop Hook 独立按上述条件判断，不需要将此字段设置为 300 秒。
- 管理员可在“配额与规则”选择超额策略，默认仅提醒。macOS 使用系统通知，Windows 使用消息框。PreInvocation 只读本地核验结果和锁定缓存。
- 开启自动锁后，管理员默认豁免，手动锁定优先。单池超额可明确选择另一池，自动选模或未识别模型会暂停。独立费用上限或双池超额可能暂停全部模型。暂估用量较大时也可锁定，开启“用量同步核实后再自动锁定”可等待补传。重新核算后，客户端下次同步获取解锁结果。
- 锁定后仍有明显新增用量，服务端可在后续同步中记录 `lock.bypassed` 高危审计事件。该判断有宽限和去重，无法实时阻止所有客户端。
- 看板按小时数据估算 Token/s 和每小时预测值。当前小时没有数据时，回退到近 6 小时平均并标明旧样本。

## AGY 命令边界

| 目的 | 唯一允许的命令 |
| --- | --- |
| 账号检查 | `agy login --status` |
| 额度读取 | `agy usage` |

主动检查可以随时执行，不受间隔限制。

```sh
agy-family account check
```

加入家庭组时会自动尝试安装本地统计 Hook。安装失败时可以手动重试：

```sh
agy-family hook install
```

需要手动持续监控时，可以在当前终端运行 `agy-family sync --watch`。它只在用户主动启动的进程中轮询，不会写入常驻任务，也不会由 Hook 自动启动。

卸载：

```sh
agy-family hook uninstall
```

手动刷新当前已匹配账号的额度：

```sh
agy-family sync --refresh-quota
```

## 账号切换注意事项

1. 切换 AGY 登录账号后，在发起下一条请求前运行 `agy-family account check`。该命令只更新本机，可随时执行。需要立即更新看板时，再运行 `agy-family sync`。
2. 未主动检查时，客户端沿用上一次观察，直到下一次符合条件的 Stop 或同步检查。切换和检查之间的用量可能被计入原账号，原有锁定也可能短暂生效。
3. 同账号连续区间合并，其他账号、未登录和检查失败的区间都排除。检查记录保存在本机 `~/.config/agy-family/account-windows.json`。
4. 服务端仅收到匹配、其他账号或未核验状态。其他私人账号的邮箱和哈希都留在本地。切回家庭账号并核验后可以补传尚未上报的家庭用量。

## 源码安装和部署

### 从源码安装 CLI

其他人拉取源码后，在仓库根目录执行：

```sh
git clone https://github.com/misuqian/agy-family.git
cd agy-family
npm install -g .
agy-family --help
```

开发时也可以使用 `npm link`。之后 `git pull` 获取的源码会直接被命令使用：

```sh
npm link
agy-family doctor --offline --json
```

要求 Node.js `>=22.13.0`。如果 npm 全局 bin 目录不在 `PATH`，将 `npm prefix -g` 对应的全局命令目录加入 `PATH`（macOS/Linux 为该路径下的 `bin`）。

把下面这段提示词交给 AI：

```text
请将 https://github.com/misuqian/agy-family.git clone 到本地，进入 agy-family 仓库根目录，执行 `npm install -g .`，然后执行 `agy-family hook install`，最后执行 `agy-family hook status` 确认 Stop 和 PreInvocation Hook 已安装。
```

### Cloudflare Workers + D1

```sh
agy-family deploy
```

在源码目录安装后执行。该命令使用当前 CLI 自带的 Worker、服务端和页面，通过 Wrangler 部署到执行者的 Cloudflare 账号，并创建或复用 D1 数据库。看板 UI 来自本仓库的 `packages/server-core/src/ui/`，无须部署另一套前端。

已有看板时，更新源码并执行 `npm install -g .`，用 `agy-family host show` 核对原目标，再执行 `agy-family deploy`。也可从仓库根目录直接运行 `node packages/cli/bin/agy-family.mjs deploy`。仅修改本地文件不会改变已部署的 Worker。更新后请刷新网页，成员也应更新本地 CLI 以使用新统计逻辑。

### Node.js + SQLite 自托管

```sh
agy-family serve --port 8787
```

该命令在当前机器启动看板服务并保存数据库。Docker 用户可从源码根目录执行 `bash scripts/docker-deploy.sh` 在本机构建镜像，脚本复用已有配置和数据卷。

## 邀请与加入

管理员邀请时必须填写绑定邮箱：

```sh
agy-family invite "Alice" --email "alice@gmail.com" --quota 20
```

成员使用邀请码加入：

```sh
agy-family join "agyfam://join?d=..."
```

加入流程会先读取邀请绑定邮箱哈希，再执行一次 `agy login --status`。账号不一致或未登录时不会保存成员席位。

## 家庭组统计起始时间

打开 **家庭组管理 → 配额与规则 → 家庭组统计起始时间**，按 UTC+8（北京时间）填写并保存，清空后保存可取消限制。数据库保存 Unix 毫秒时间戳。

- 按每条记录的毫秒时间戳过滤后再按小时聚合。选择 14:35 时，首小时只统计从 14:35 开始的记录。
- 起算时间至首次账号检查之间，按成员绑定邮箱做历史估算，并标记为 `estimated-before-first-check`。
- 已有检查记录按实际账号区间归属。
- 个人账号区间、未登录区间和检查失败区间不计入。
- 修改后，客户端下次同步会重算本地可读的历史记录，最多回溯 400 天。服务端分摊随成员补传重新计算。缺少起算时的官方余额快照时，周池分摊包含历史估算。

完整方案见 [`docs/AGY_FAMILY_LATEST_PLAN.md`](./docs/AGY_FAMILY_LATEST_PLAN.md)。

## 隐私边界

- 管理员填写的绑定邮箱和 SHA-256 哈希保存在家庭看板。公开页面默认遮挡邮箱和 IP。同步包含小时用量、模型、设备标识、客户端版本、匹配状态、汇总计数和匿名会话计数，可附带匹配账号的额度快照。服务端可记录请求 IP。提示词、回复、代码、文件路径和 AGY 凭据不会上传。
- 看板移除了自动版本查询。管理员可设置本地最低客户端版本要求。Cloudflare Workers 默认启用平台可观测性，部署及运行日志可在自己的 Cloudflare 账号查看。
- 部署及价格缓存刷新会读取 `models.dev`，失败可回退到 GitHub 上的 LiteLLM 公开价格表。请求使用 GET，不携带成员数据。客户端也会刷新本地价格缓存。缓存有效期 24 小时，失败冷却 6 小时。
- 告警 Webhook 由管理员配置，可能发送成员名、部分设备标识、用量和异常信息。Deploy Hook 由管理员保存地址并确认触发，可选的部署令牌独立于 AGY。使用 CLI 部署时可以将两项都留空。
