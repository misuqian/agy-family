# agy-family

自托管的 Antigravity 家庭组用量看板。按 AGY 登录邮箱统计 Token、参考费用和周额度分摊。

> **切换 AGY 账号后，下一轮对话前运行 `agy-family account check`。** 当前登录邮箱以 `agy login --status` 为准。切回家庭账号也要检查。

## 核心改动

- **账号归属**　邀请必须绑定邮箱，加入时核对 AGY 登录账号。连续同账号区间合并，个人账号、未登录和检查失败的区间不计入。检查记录仅存本机 `~/.config/agy-family/account-windows.json`。
- **每次 Stop 都统计**　只读本地 SQLite，保存未上报用量。首次 Stop、距上次上报满 **5 分钟**，或累计新增参考费用达到家庭日预算的 **1%** 时，检查账号并批量上报。没有新 Stop 就等下次或手动 `sync`，不安装常驻任务。
- **官方额度**　账号匹配时，批量上报优先调用 `agy usage --json`，格式不可用才回退一次 `agy usage`。同账号同批复用结果，采样时间取成功命令的发出时间。周额度和 5 小时余额分开显示。
- **成员分摊**　按同一周池内的加权参考费用分摊已消耗额度。Carbon 默认按 **3× 估算**，管理员可在“配额与规则 → 参考定价”调整。倍率不改变 API 参考费用、Token 数或官方余额。
- **Token 统计**　看板总览、成员列表和 CSV 均按 `未缓存输入 + 输出 + 缓存命中输入` 拆分，思考已含在输出中。命中率为缓存命中输入占全部输入的比例。CSV 保留精确整数。
- **API 估值**　按具体型号的当前参考价计算未缓存输入、缓存命中输入和输出费用。Flash 与 Lite 分开计价，Preview 可沿用基础型号价格。先汇总所有小时，再将美元总额、前两名模型和其余模型合计分别四舍五入到美分。
- **Token 速度**　按 `(未缓存输入 + 输出) ÷ 秒数` 估算，优先用本小时，缺少数据时取此前 6 个完整小时。
- **超额处理**　默认仅提醒，macOS 用系统通知，Ubuntu/Linux 桌面用 `notify-send`，Windows 用消息框。Ubuntu 需要安装 `libnotify-bin` 并在桌面会话中运行。开启自动锁后，PreInvocation 只读取本地核验与锁定缓存，管理员默认豁免。单池超额时可明确选择另一池。

## 安装与加入

需要 Node.js ≥ 22.13、Git 和已登录的官方 AGY。先登录邀请绑定的邮箱。

```sh
git clone https://github.com/misuqian/agy-family.git
cd agy-family
npm install -g .
agy-family join "管理员发来的完整邀请码"
agy-family hook status
```

加入时自动安装 Stop 和 PreInvocation，退出最后一组自动移除。首次同步若没有同账号 2 小时内且尚未重置的周额度，会立即刷新一次。

**给 AI 的安装提示词**

```text
请将 https://github.com/misuqian/agy-family.git clone 到本地，进入 agy-family 仓库根目录，执行 `npm install -g .`，然后执行 `agy-family hook install`，最后执行 `agy-family hook status` 确认 Stop 和 PreInvocation Hook 已安装。
```

## 常用命令

| 操作 | 命令 |
| --- | --- |
| 检查当前 AGY 账号，仅更新本机 | `agy-family account check` |
| 上报用量和已有额度缓存 | `agy-family sync` |
| 仅带缓存，跳过主号待处理的刷新请求 | `agy-family sync --no-probe` |
| 立即读取最新额度并上报 | `agy-family sync --refresh-quota` |
| 更新本地源码后同步 | `agy-family sync --update` |
| 更新源码并刷新额度 | `agy-family sync --update --refresh-quota` |
| 查看今日或近 7 天用量 | `agy-family status` 或 `agy-family status --period 7d` |
| 打开看板 | `agy-family open` |
| 列出家庭组、指定组同步 | `agy-family ls`、`agy-family sync --group 1` |
| 手动持续同步，按 Ctrl+C 结束 | `agy-family sync --watch` |
| 预览数据，不上传 | `agy-family sync --dry-run` |
| 查看上次上报内容，仅限本机查看 | `agy-family audit` |
| 查看或刷新本地 API 参考价格 | `agy-family pricing`、`agy-family pricing sync` |
| 安装、检查、移除 Hook | `agy-family hook install`、`agy-family hook status`、`agy-family hook uninstall` |
| 退出家庭组 | `agy-family leave` |

**切换账号**　`account check` 可随时执行。检查前可能沿用上一账号的归属和锁定状态。切回家庭账号后，如需立即更新看板，再运行 `agy-family sync`。

**更新源码**　只有 `sync --update` 会拉取 [本仓库](https://github.com/misuqian/agy-family) `origin` 的同名分支，只允许快进。更新后用新代码同步，失败则提示并继续用本地版本。看板按设备显示提交号，点击复制完整值。未提交改动不计入哈希。

**更新 Hook**　源码链接安装时，原目录更新后下次 Hook 自动使用新代码，无需重装或重新加入。若正在运行 `sync --watch`，请重启该命令。移动仓库或更换 Node 导致旧路径失效时，在新目录依次执行 `npm link`、`agy-family hook install`、`agy-family hook status`。

## 管理员

| 操作 | 命令 |
| --- | --- |
| 部署或更新自己的 Cloudflare Workers + D1 | `agy-family deploy` |
| 查看部署目标、切换目标 | `agy-family host show`、`agy-family host use 1` |
| 邀请成员并分配 20% | `agy-family invite "张三" --email "zhangsan@gmail.com" --quota 20` |
| 查看主号额度缓存、主动刷新 | `agy-family master status --no-probe`、`agy-family master sync --refresh` |
| 本机启动 Node.js + SQLite | `agy-family serve --port 8787` |
| 本地源码构建 Docker 服务 | `bash scripts/docker-deploy.sh` |

- **统计起点**　在“家庭组管理 → 配额与规则 → 家庭组统计起始时间”按北京时间设置。下一次同步按毫秒重算可读历史，最多回溯 400 天。首次检查前的用量按绑定邮箱估算。
- **同步间隔**　默认 180 秒，可设 15–3600 秒。只影响 `sync --watch`、普通静默同步和在线状态。主号普通同步会处理管理员的额度刷新请求。
- **锁定与解锁**　手动锁优先。自动锁可等用量核实后生效，补传重算后再次同步可更新锁定。锁定后仍有明显新增用量时，后台可记录 `lock.bypassed`。
- **更新看板**　`deploy` 把本仓库的 UI 和服务端一起部署到你的 Cloudflare 账号。更新 CLI 后先确认 `agy-family host show` 的目标，再执行 `agy-family deploy`。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 找不到 `agy-family` | 在源码目录运行 `npm link`，再执行 `agy-family --help`。仍找不到时检查 `npm prefix -g` 对应的命令目录是否在 PATH 中。 |
| 无法加入、切号后暂停统计或锁定未解除 | 用 `agy login --status` 确认绑定邮箱，切回后依次运行 `agy-family account check`、`agy-family sync --refresh-quota`。 |
| 对话结束后看板没变 | 执行 `agy-family hook status`。缺失时运行 `agy-family hook install`，再执行 `agy-family sync`。 |
| 周额度待同步 | 执行 `agy-family sync --refresh-quota`。遇到限流、权限错误或超时，先排查官方客户端，避免重复刷新。 |
| 某个周池的份额待核对 | 展开成员看原因，无需手动确认。缺少用量时，在用过该池的设备上执行 `agy-family sync --full --days 31`。读数过期时执行 `agy-family sync --refresh-quota`。服务端自动重算。 |
| 只有一人使用，组内占比显示 100% | 这是已上报参考费用占比。看“官方剩余额度”和成员详情的个人周限额。5 小时余额单独显示。 |
| 需要补传历史 | `agy-family sync --full --days 31`。个人账号、未登录和检查失败区间会排除。 |
| 旧版没有 `sync --update` | 在原源码目录确认分支，执行 `git pull --ff-only`、`agy-family sync`。若 CLI 仍指向旧副本，按上方“更新 Hook”重新链接。 |
| 更新提示未提交、分叉或未关联 Git | 在 agy-family 源码目录用 `git status -sb` 检查分支与改动。处理后重试 `agy-family sync --update`。未关联源码时先执行 `npm link`。 |
| 提交号没显示或网页还是旧版 | 成员更新 CLI 并同步，管理员重新部署原看板。用 `agy-family audit` 核对 `client.commitHash`。 |
| macOS 没有提醒 | 检查系统设置里的通知权限和专注模式。Windows 使用消息框。 |
| Ubuntu 没有提醒 | 安装 `sudo apt install libnotify-bin`，确认在图形桌面会话中运行，并检查 `notify-send "测试"` 是否能弹出通知。SSH、纯终端或没有 D-Bus 会话时无法弹桌面通知。 |
| 仍无法同步 | 运行 `agy-family doctor --offline` 检查本地状态，`agy-family status` 检查看板连接。 |

## 隐私与外部请求

同步会发送匹配状态、小时用量、设备标识、客户端版本和提交号、匿名会话计数及可用额度快照。服务端保存邀请绑定邮箱，可记录 IP。其他账号的邮箱、账号区间和哈希只保存在本地。不会上传提示词、回复、代码、路径或 AGY 凭据。

不安装 StatusLine，不读取 OAuth 凭据，不调用 Cloud Code、`agy -p` 或临时 settings。看板不自动检查版本。价格缓存从 models.dev 或 LiteLLM 读取公开价格表，不携带成员数据。Cloudflare 可记录平台日志。告警 Webhook 和 Deploy Hook 由管理员选配。

[同步与额度分摊方案](./docs/AGY_FAMILY_LATEST_PLAN.md) · [English](./README.en.md)
