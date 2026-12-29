# Claude 遥控台

`/claude/` 使用栖站登录，运行的是 VPS 独立容器内的官方 Claude Code。无需绑定电脑；没有客户端下载、设备注册、外部 agent 或兼容 API。门户现有 `/v1` 和其他遥控台保持原样。

## 使用

1. 登录栖站，打开 Claude 遥控台，点击「登录 Claude」。
2. 在终端中打开官方授权链接，使用自己的 Claude 账号授权，按官方提示将一次性授权码粘贴回终端，按 Enter。不要把密码、授权码或令牌发到聊天或仓库。
3. 新建项目，再新建会话。新建和恢复会话默认带 `--dangerously-skip-permissions`，工具执行免逐次审批。终端保留官方提问、工具执行和 slash 命令。`/model` 切换模型，`/help` 查看命令。
4. 手机上可用输入框填入文本，再用 Enter 确认；方向键选择选项，Esc 取消，Ctrl+C（中断）停止本轮。全屏仍保留栖站导航。
5. 关闭网页不结束任务，重新打开会自动连接运行中的终端。结束终端会中断当前进程，项目文件与官方会话记录保留，可以重新打开继续。

当前资源配额支持一个交互终端。登录终端 15 分钟超时，其屏幕只在内存中保留并在退出时清空；普通工作终端不会因为关闭页面或固定 15 分钟而自动终止。历史列表按项目展开，每次加载 5 个，可重命名、归档、恢复。服务重启后的会话通过官方 transcript 恢复，不保证恢复未完成的工具调用或尚未保存的输入。

官方账号是否可调用模型、可用模型和额度由账号本身决定。部署与 CI 不使用任何用户账号，不验证真实推理；需要登录后进行实测。

## 访客分享

在当前终端点「分享会话」，或在未归档的会话旁点「分享」。设置至少 8 位的独立密码，选择 1 小时、1 天（默认）、7 天或 30 天。复制完整链接，另行发送密码。链接仅在创建时显示一次，丢失时请撤销后重新生成。访客用浏览器打开链接即可，无需栖站密码。

- **仅查看**为默认权限。访客可以查看、复制实时输出和该会话的历史内容。分享前请确认其中没有不希望公开的内容。终端停止时访客会等待分享者打开会话。
- **完整操作**需要额外确认。访客能在执行器空闲时恢复此会话，与分享者共同输入命令、回答问题和操作终端。所有参与者都能看到终端回显。请只授权给完全信任的人，操作会使用你的 Claude 额度。**会话链接只限制网页接口，无法隔离终端内的命令权限。** 当前执行器默认免审批，命令可读写执行器内的其他项目、配置和凭据。
- 在「分享管理」逐条撤销链接。撤销会断开该链接的实时连接，已发出的任务仍会继续，已经复制的内容无法收回。访客点「退出分享」只退出自己的浏览器。停止终端和归档不会撤销已发的链接。
- 单个部署最多保留 40 条有效链接，同时最多连接两个访客终端。访客不能通过页面进入官方登录终端、项目和文件管理、其他会话或站内 API。登录终端和已归档会话不能创建邀请。

分享口令使用独立盐值保存摘要。链接随机密钥位于 URL 片段，打开后从地址栏移除，验证时通过同源 POST 提交。验证成功后签发仅对这条链接路径生效的 HttpOnly Cookie。所有访客请求都由门户根据授权记录确定会话，实时连接逐帧检查权限和到期时间。仅查看连接只允许心跳和输出确认。更新此功能仅需部署门户，保留原有 Claude 执行器和存储卷。

## 部署与回滚

已启用 Obsidian、Claude 和协作房间的部署保留全部四个配置文件。首次启用自动更新时先确认可以中断当前终端，只更新这两个服务。

```sh
compose() {
  docker compose -f compose.yml -f compose.obsidian.yml -f compose.claude.yml -f compose.rooms.yml "$@"
}
compose build claude-runtime
compose up -d --no-deps claude-updater
compose logs --tail 10 claude-updater
# 确认版本检查成功后再切换执行器
compose up -d --no-deps claude-runtime
compose exec -T claude-runtime claude --version
```

首次启用时在服务器私密目录生成 `.claude.env`（权限 0600），包含随机生成的至少 32 字节 `CLAUDE_GATEWAY_KEY`。它仅供门户与执行器签名请求，不能作为浏览器登录凭据。不要提交该文件。部署先备份源码、镜像与持久化数据，回滚时恢复上一版镜像及对应 Compose 配置，不覆盖用户新数据，不删除卷。

### Claude Code 自动更新

`claude-updater` 启动时和每次成功检查 30 分钟后查询 [Anthropic 官方 npm 包](https://code.claude.com/docs/en/setup#install-with-npm) 的 `latest`。只接收更高的正式版本号。程序按 CPU 架构下载对应版本的官方 Linux 原生包，禁止执行 npm 生命周期脚本。发布前用空白的临时用户目录检查实际版本、启动选项、登录状态格式、官方提供商和 Remote Control 禁用策略。检查失败时保留当前程序，5 分钟后重试。连续 2 小时没有成功检查会导致健康检查失败，首次启动宽限 10 分钟。

更新服务使用独立网络，唯一的持久化挂载是 `claude-cli`。它没有网关密钥、登录凭据、用户项目或 Docker socket。执行器只读挂载同一个卷，保留进程内自更新禁用设置。空卷由镜像中的固定版本初始化。验证通过后原子替换可执行文件，运行中的终端继续使用旧版，新建、结束后重新打开和恢复的终端使用新版。刷新网页只会重新连接原来的进程。

用 `compose logs --tail 10 claude-updater` 查看最近检查，用 `compose exec -T claude-runtime claude --version` 查看新进程会用到的版本。若新版运行异常，使用上方的 `compose` 函数暂停更新并恢复上一版。确认恢复后保留暂停状态，等上游修复再执行 `compose start claude-updater`。

```sh
compose stop claude-updater
compose run --rm --no-deps --entrypoint sh claude-updater -ec '
  cd /opt/claude-cli
  ./previous --version
  mv -Tf previous claude
'
compose exec -T claude-runtime claude --version
```

- `claude-home`：官方账号授权、配置、原生会话记录，仅 Claude 容器可见。
- `claude-state`：项目和会话目录 SQLite，仅 Claude 容器可见。
- `claude-workspaces`：用户项目文件，仅 Claude 容器可见。
- 门户只保留原有数据和只读笔记挂载，不挂载 Claude 账号或 Obsidian 私密配置。
- 执行器以非 root 用户运行，系统目录只读，不挂载 Docker socket 或宿主目录，不开放宿主端口。资源上限为 512 MiB 内存、0.5 CPU 和 128 个进程。另可使用最多 384 MiB 交换空间，内存与交换合计上限为 896 MiB。
- 更新器可使用最多 384 MiB 内存和 192 MiB 交换空间，合计上限为 576 MiB。实际可用交换空间受宿主机限制。
- 内部控制网络只供门户与执行器通信，执行器另有出站网络访问官方服务和开发依赖。它不是恶意代码多租户沙箱，适用于岛主自己的任务。

门户逐次校验登录 cookie、写请求的同源 Origin 和 JSON 类型。内部请求含方法、路径、查询、正文摘要、时间和一次性 nonce 的 HMAC，执行器拒绝重放。没有跨登出继续可用的独立客户端令牌。终端使用同源 WebSocket 双向长连接，经门户校验后通过签名握手连接私有执行器；门户逐帧和定时检查登录状态，退出登录主动关闭连接。

普通输入在当前任务结束后的微任务中发送，不额外等待 8ms 定时器；Enter、Esc 和控制键立即发送。同一任务的输入仍按顺序合并，多个批次可同时等待确认，以 UUID 去重，不再逐次等待 HTTP 往返。确认丢失时暂停输入并自动重连，恢复后提示先核对终端结果，不重放不确定的指令。

尺寸调整单独按序处理，不阻塞按键、Ctrl-C、渲染确认或心跳。服务端将等待解析的 PTY 碎片按最多 64KiB 合并，保留字符、ANSI 顺序与现有背压；解析提交后在事件循环中推送，不再添加 8ms 输出定时器。浏览器完成渲染后确认游标，每个连接限制待确认帧数和字节量，允许多帧连续推送；慢客户端断开后按游标或有界快照恢复。HTTP 输出接口仅用于兼容与断线探测，正常连接不轮询。心跳、前台唤醒和在线事件负责恢复连接，软键盘及视口变化会同步终端尺寸。

只给子进程固定环境变量，不继承门户密钥、代理地址或本机 Claude 的 API 配置。不可修改的 managed settings 将 provider 限为 `anthropic`、登录方式限为 `claudeai`，关闭 Remote Control。工作会话通过启动参数 `--dangerously-skip-permissions` 默认跳过工具权限审批，登录终端不带此参数；独立容器的文件与网络隔离保持不变。

该参数是 Claude 进程的启动参数，不能靠向已打开的对话输入它来改变启动方式。升级前已经运行的终端需要先结束，再从会话列表重新打开（通过官方 transcript 恢复）；网页重连不会重新启动进程。部署前须确认没有运行中的终端，或由使用者明确同意中断后再重启执行器。首次启用可能出现官方模式确认，请在终端确认。

## 验证与依赖

终端工具栏提供「网页全屏」「终端全屏」与「显示设置」。「网页全屏」只铺满当前网页，保留浏览器标签栏和地址栏，不调用浏览器原生全屏；可点「退出网页全屏」恢复。「终端全屏」独立于页面布局扩展；支持原生全屏的浏览器会隐藏浏览器边框，否则使用可见视口全屏，并适配横竖屏、软键盘与安全区域。全屏默认收起输入工具，可随时展开或退出，不重建连接、清空画面或丢弃未发送草稿。原生全屏可通过浏览器退出；页面内全屏聚焦终端时 Esc 仍交给 Claude，使用「退出终端全屏」返回。

显示设置包含跟随栖站、浅色纸张、深色森林、经典黑、柔和暖色五种配色，等宽字体、10–32px 字号、1.0–1.8 行距，以及光标形状和闪烁。设置即时应用并保存在当前浏览器，可恢复默认；只记录外观偏好，不保存终端输入。全屏期间登录失效仍会隐藏终端并返回登录页。

- Go：匿名保护、同源检查、登录撤销、路由白名单、请求签名和正文上限。
- 真实 PTY 测试：并发互斥、输入去重、实时推送与游标恢复、签名握手、输出有界、归档、历史恢复、终止、路径逃逸防护、登录屏幕清理。
- Chromium / WebKit：官方登录流程模拟、项目、移动端输入、全屏、归档和退出。
- 容器内直接运行官方 CLI，检查未登录状态、provider 策略及 Remote Control 禁用；不消耗模型额度。

网页和桥接代码沿用本仓库 MIT。终端采用 MIT 的 [xterm.js](https://github.com/xtermjs/xterm.js)、[node-pty](https://github.com/microsoft/node-pty)、[ws](https://github.com/websockets/ws)，依赖许可保留在安装包中。官方 Claude Code 不是本仓库 MIT 的一部分，由镜像通过 npm 安装，遵循其[使用条款](https://code.claude.com/docs/en/legal-and-compliance)，未复制或发布用户凭据。

参考：[CLI 命令](https://code.claude.com/docs/en/cli-reference)、[托管设置](https://code.claude.com/docs/en/settings-reference)。

### 交互延迟回归

`tests/claude-live.mjs` 使用隔离的 PTY fixture，通过实际门户和签名 WebSocket 验证 Chromium/WebKit 回显、重连、终止与无输出轮询。CI 会启动 `deploy/claude/test/live-fixture.mjs`，不调用模型。

同一隔离环境可运行 `BENCH_URL=http://127.0.0.1:8190 BENCH_LABEL=websocket BENCH_RESULTS=/tmp/claude-latency.json node tests/claude-latency.mjs`，测试 0/100/200ms 注入往返延迟，每档 20 个单键回显样本和一次 20 字符连续输入，输出 p50/p95。基线需用旧版本门户连接同一 fixture；这些结果只衡量交互链路，不代表真实模型生成时间或手机网络。

fixture 设置 `CLAUDE_TEST_REDRAW=true` 可在输入时持续重绘 26 行 ANSI 画面，每秒 30 次，用于对照执行过程大量输出时的按键回显。比较版本必须使用相同 CPU/内存限额；不向真实 Claude 会话发送测试指令。`socket.test.mjs` 刻意挂起尺寸调整，验证普通输入、Ctrl-C 和心跳在解除挂起前完成，防止回归到共用队列的阻塞。

## 自动恢复、复制与连接质量

网络中断、输入回执丢失和浏览器连接卡死均会自动重连，重试间隔由 0.5 秒逐步增加到最多 5 秒。连接握手及首帧等待有 10 秒超时；恢复检查最多等待 5 秒，且不阻塞 WebSocket 恢复。续接原 PTY 和渲染游标，保留全屏、外观及草稿。未确认的输入不会自动重发，页面会提示先查看终端结果。登录失效、权限拒绝或终端确已结束时停止重试；不会自动重启 Claude 任务。

工具栏「复制」支持选中文字、当前屏幕、当前浏览器已保留的全部记录，输出为不含 ANSI 控制码的纯文本。选中文字时 Ctrl/Cmd+C 复制，无选择时保留终端 Ctrl+C 的中断行为。浏览器拒绝自动复制时提供可选中的文本框，适用于手机和原生全屏；终端内容不会因复制功能保存到本地存储或日志。

标题右侧显示连接状态、四格信号、延迟与丢包率。延迟来自浏览器到执行器的应用层 ping/pong，约每 5 秒采样；丢包率是最近最多 20 次心跳中 15 秒超时或断连的比例，不是底层 TCP/IP 丢包率。后台暂停不计入；无样本显示「--」。信号格综合往返延迟和心跳丢失率，重连中显示零格。


## Project downloads and terminal clipboard

The **项目文件** button opens the selected project's directory browser. All
sessions in a project share its files. Refresh after generation, download a
single file, or download the current directory/subdirectory as ZIP. Save outputs
under the Claude project working directory. Downloads keep the terminal open.
Files under Claude's home or state directories are intentionally unavailable.

The private `claude-files` service mounts only `claude-workspaces:/workspaces:ro`.
It has no published port and only joins the internal control network. The portal
uses `CLAUDE_FILES_URL` and signs every request with the existing gateway key;
browser cookies and upstream credentials are not forwarded. Every browser
request requires an active portal session. The portal itself receives no new
volume mounts. Deploy with all production overlays; this feature requires only
`up -d --no-deps claude-files portal`, not a Claude runtime restart.

Hidden entries, dependency caches, symlinks, hardlinked files and special files
are excluded. Paths are resolved through directory descriptors with
`O_NOFOLLOW`. Single files are limited to 512 MiB; ZIPs to 128 MiB of original
data and 2000 scanned entries. One ZIP build/two downloads may run concurrently.
The service's temporary ZIP storage is bounded to 160 MiB. Files changing while
being packed return a retryable error. Large downloads are handed to the browser
instead of retaining the entire file in the page's memory. Interrupted downloads
can be retried; resumable Range downloads are not currently offered.

Right-click the terminal (or open the toolbar's **复制** menu) for selection,
screen and history copying, clipboard paste with a manual fallback, history
search, TXT export, scroll controls, fullscreen and an explicit Ctrl+C action.
Copying a selection never sends Ctrl+C. Paste uses xterm's native paste protocol
without appending Enter. History operations cover only the terminal buffer
retained by the current browser, not the complete server-side Claude session.
Clipboard access still depends on browser permission; all menu operations work
without replacing the terminal or its WebSocket.


The terminal menu follows the portal's Animal Island theme in light and dark
mode. Copy selection and paste stay at the top level. Other commands are grouped
under selection/copy, history/records and terminal/display. Desktop submenus flip
left at the viewport edge and preserve the active group while the pointer moves
diagonally through a bounded safe cone toward it. Phones use inline, one-at-a-time
accordion groups. Arrow Right opens/focuses a group; Arrow Left/Escape returns to
its trigger. Escape outside a submenu dismisses the menu.

## 连续回看与选区翻译

向上滚动、触摸滑动和拖动右侧滑块共用同一条滚动区域。早期对话按当前终端的字体、行高和配色排列，紧接浏览器保留的 xterm 输出。回看期间终端继续接收数据，点右下角的向下箭头可以回到最新位置。尚无已保存对话的会话和登录终端沿用 xterm 自带的滚动条。

早期对话取自 Claude 保存的用户与助手文字。生成期间向上滚动也会检查新保存的记录，补入内容时保持阅读位置。已经显示在终端内的完整消息暂时隐藏，移出屏幕后自动回到历史中。加载历史不会向 PTY 写入内容。

Claude 全屏界面重绘时，浏览器会根据连续两屏中重合的行，临时保留向上移出的文字，最多 1500 行。临时文字仅保存在当前会话页面的内存中，正式记录到达后会尽量合并去重。刷新页面或切换会话会清除临时文字。整屏替换、首次打开前的输出和没有足够重叠的画面无法靠这种方式还原，需要等 Claude 保存对应的对话。登录终端不参与临时记录。

在工作会话中选中实时输出或已保存对话的文字，右键点「AI 翻译」。工具栏「复制」菜单内也提供同一入口。仅在主动触发后将选区交给栖站翻译接口，默认中文译成英文、其他语言译成中文。可以切换目标语言、查看原文、重新翻译或复制译文。请勿选中敏感凭据。登录终端隐藏翻译入口。

The private claude-context service requires Docker volume subpath support and
an initialized Claude home. For a fresh installation, start claude-runtime
first and initialize .claude/projects as the Claude user before starting
claude-context. Only that subdirectory is mounted read-only in the reader.
The reader accepts signed session requests and disables all file routes.
It skips tool blocks, metadata, sidechains and lines over 2 MiB. Files over
256 MiB are rejected. Responses are limited to 3 MiB of messages or 10000
entries and indicate when records were skipped for size.
