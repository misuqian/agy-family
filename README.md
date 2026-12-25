# agy-family

**Google Antigravity 家庭组用量同步与成员分摊看板。**

> 当前版本只读取本地数据库中的数值用量，并保留两个官方只读命令边界。账号归属检查只执行 `agy login --status`，额度读取只执行 `agy usage`。加入家庭组时会自动尝试注册安全的 Stop / PreInvocation Hook，失败时可运行 `agy-family hook install` 重试。Stop Hook 负责本地统计和节流上报，PreInvocation 只读取本地缓存的锁定状态，不读取凭据。
>
> 项目不安装或运行 StatusLine，不读取 OAuth、refresh token、Keychain、Credential Manager、IDE 状态库或凭据文件，不调用 Cloud Code，不使用 `agy -p`、`agy --settings` 或 `agy usage --json`。

## 功能

- 只读取本地数据库中的时间、模型、Token 和估算费用。
- 看板根据已聚合小时用量显示 Token/s 速度估算和每小时预测值，缺少当前小时数据时回退到近 6 小时平均，并标记为旧样本。
- 邀请必须绑定成员邮箱。成员加入前强制执行 `agy login --status`，当前邮箱哈希不匹配时拒绝加入。
- 账号检查记录保存在 `~/.config/agy-family/account-windows.json`。
- 每次 Stop Hook 都执行一次本地额度统计。
- Hook 判断距离上次上报是否已超过 5 分钟。超过才上报，窗口内的变化合并到同一批次。
- 距离上次上报超过 5 分钟时，Hook 同时强制检查一次账号。
- Hook 判断累计本地额度变化是否超过已知总额度的 1%。超过时立即强制检查账号并上报一次。
- 没有 Stop Hook 触发时，不主动扫描、不主动检查账号、不主动上报。
- 不运行常驻 Monitor、LaunchAgent、Windows 任务计划或 AGY 进程轮询。所有自动逻辑都由 AGY Hook 触发。
- 同账号连续区间合并，账号变化、未登录或检查失败时创建新的本地区间记录。
- 家庭绑定邮箱区间计入，个人账号区间、未登录区间和检查失败区间排除。
- 管理员可以设置家庭组统计起始时间。输入和展示统一使用 UTC+8，服务端存储 Unix 毫秒时间戳。
- 管理员修改起算时间后，客户端清理增量基线并重新计算对应历史用量。
- 服务端只接收匿名小时用量桶，不接收提示词、回复、代码、路径或 Google 凭据。

## AGY 命令边界

| 目的 | 唯一允许的命令 |
| --- | --- |
| 账号检查 | `agy login --status` |
| 额度读取 | `agy usage` |

Stop Hook 在 5 分钟上报窗口到期或累计额度变化达到 1% 时检查账号。主动检查可以随时执行，不受间隔限制。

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

额度刷新只通过以下命令触发：

```sh
agy-family sync --refresh-quota
```

## 账号切换注意事项

1. 切换到新的 AGY 账号后，建议运行 `agy-family account check`。如果不主动执行，下一次 Stop Hook 在达到自动检查间隔时才会检查账号。
2. 同账号连续区间会合并，账号变化会创建新的本地区间记录。
3. 家庭绑定邮箱区间才会计入家庭组，个人账号区间不会计入。
4. 账号日志只保存在本地，管理员看不到成员切换到的私人邮箱明文。
5. 不要导出 AGY 凭据、注入设置、安装状态栏或使用高并发账号轮换工具。

## 管理员部署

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

要求 Node.js `>=22.13.0`。如果 npm 全局 bin 目录不在 `PATH`，把 `npm bin -g` 对应的目录加入 `PATH`。

把下面这段提示词交给 AI：

```text
请将 https://github.com/misuqian/agy-family.git clone 到本地，进入 agy-family 仓库根目录，执行 `npm install -g .`，然后执行 `agy-family hook install`，最后执行 `agy-family hook status` 确认 Stop 和 PreInvocation Hook 已安装。
```

### Cloudflare Workers + D1

```sh
npm i -g agy-family
agy-family deploy
```

该命令部署到执行命令者自己的 Cloudflare 账号和 D1 数据库。

### Node.js + SQLite 自托管

```sh
npm i -g agy-family
agy-family serve --port 8787
```

该命令在指定机器启动看板服务，数据库保存在该机器上。

## 邀请与加入

管理员邀请时必须填写绑定邮箱：

```sh
agy-family invite "Alice" --email "alice@gmail.com" --quota 20
```

成员使用邀请码加入：

```sh
npm i -g agy-family
agy-family join "agyfam://join?d=..."
```

加入流程会先读取邀请绑定邮箱哈希，再执行一次 `agy login --status`。账号不一致或未登录时不会保存成员席位。

## 家庭组统计起始时间

管理员后台的“家庭组统计起始时间”固定按 UTC+8 输入和展示，数据库保存 Unix 毫秒时间戳。

- 起算时间之前的本地记录忽略。
- 起算时间至首次账号检查之间，按成员绑定邮箱做历史估算，并标记为 `estimated-before-first-check`。
- 已有检查记录按实际账号区间归属。
- 个人账号区间、未登录区间和检查失败区间不计入。
- 修改起算时间后，客户端下次同步会清理本地 `synced-hashes.json` 和账号账本，重新上传对应历史范围。

完整方案见 [`docs/AGY_FAMILY_LATEST_PLAN.md`](./docs/AGY_FAMILY_LATEST_PLAN.md)。

## 隐私边界

客户端只扫描本地数据库中的数值字段。所有上传内容都经过成员令牌和服务端权限校验，账号邮箱只以哈希用于归属比对。项目不会读取或上传 AGY 登录令牌。
