# agy-family 最新方案

## 目标

只保留读取本地数据库和必要的官方 CLI 只读命令，完成家庭组用量同步、账号归属和历史重算。

## 删除内容

- 删除 StatusLine、状态注入和 `/family` 自动拦截逻辑。保留安全的 Stop / PreInvocation Hook。加入家庭组时自动尝试安装，失败后仍可手动安装。Stop 负责本地统计和节流上报，PreInvocation 只读取本地缓存锁状态，不读凭据。
- 删除 OAuth token、refresh token、Keychain、Credential Manager、IDE 状态库和凭据文件读取。
- 删除 Cloud Code、独立 quota profile、`agy -p`、`agy --settings`、`agy usage --json` 以及独立登录/登出流程。
- 删除通过改写 AGY 配置来安装或恢复 StatusLine、凭据和高危集成的代码。安全 Hook 由加入流程自动尝试注册，也可通过 `agy-family hook install` 手动注册。

## 保留的 AGY 命令边界

- 账号检查只执行 `agy login --status`。
- 额度读取只执行 `agy usage`。
- Stop Hook 在 5 分钟上报窗口到期或额度变化达到 1% 时检查账号。
- `agy-family account check` 可主动强制检查一次，不受 Hook 上报窗口限制。
- 不读取命令输出之外的 AGY 凭据，也不执行其他 AGY 子命令。

## 账号归属

客户端把检查结果保存到 `~/.config/agy-family/account-windows.json`，包括检查记录和连续账号区间。

- 同一个邮箱哈希连续出现时合并区间。
- 账号变化、未登录或检查失败时创建新的区间。
- 所有账号区间和检查记录只保存在本地。
- 邀请加入前强制执行一次 `agy login --status`，当前邮箱哈希必须匹配邀请绑定邮箱。
- Stop Hook 触发时按 5 分钟上报窗口和 1% 额度阈值检查账号，手动 `account check` 立即检查。
- 不运行常驻 Monitor、LaunchAgent、Windows 任务计划，也不轮询 AGY 进程。自动逻辑只由 AGY Hook 触发。
- 家庭账号区间计入，其他个人账号区间排除，未登录或检查失败区间暂不统计。

## 家庭组统计起始时间

管理员在后台设置家庭组统计起始时间，输入和展示固定使用 UTC+8，数据库存储 Unix 毫秒时间戳。

- 起算时间之前的本地记录忽略。
- 起算时间到首次账号检查之间，按成员绑定邮箱做历史估算并标记为 `estimated-before-first-check`。
- 已有账号检查记录按实际账号区间归属。
- 管理员修改起算时间后，成员下次同步会清理本地增量基线并重新上传对应历史范围。
- 服务端继续按时间戳过滤和聚合，个人账号区间、未登录区间和检查失败区间不计入家庭用量。

## 用量同步

同步只读取本地数据库中的时间、模型、Token 和估算费用等数值字段。客户端根据账号区间和家庭组起算时间过滤，再把匿名小时桶上传到服务端。服务端按成员、设备、小时和模型聚合，不接收提示词、回复、代码、路径或 Google 凭据。

看板基于服务端已经聚合的小时桶计算 Token/s 速度估算。当前小时有用量时优先使用当前小时，当前小时没有用量时回退到近 6 小时平均。数据精度受小时桶限制，页面明确标记为估算，不代表实时网络吞吐。

### 触发策略

- 每次 Stop Hook 都执行一次本地统计。
- Stop Hook 判断距离上次上报是否超过 5 分钟。超过后立即启动一次上报，期间的变化合并到该批次。
- 距离上次上报超过 5 分钟时，Stop Hook 同时强制检查一次账号。
- Stop Hook 判断累计本地额度变化是否超过已知总额度的 1%。超过时强制执行一次账号检查并上报。
- 没有 Stop Hook 触发时，不扫描数据库、不执行账号检查、不执行额度读取，也不上报。
- `agy-family sync --watch` 作为用户主动启动的临时 Monitor 保留，只在当前终端进程运行，不写入常驻任务，也不由 Hook 自动启动。
- 本地超额不修改 AGY Runtime。PreInvocation 只在服务端同步结果明确返回本地锁定状态时终止请求，并展示本地弹窗提醒。预警和超额提醒均使用系统通知，不阻断普通未锁定请求。


## 部署

`agy-family deploy` 默认部署到执行命令者自己的 Cloudflare Workers + D1。`agy-family serve` 在指定机器启动 Node.js + SQLite。两者都只部署家庭组看板服务，不接管 AGY 运行时。
