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

## 部署与回滚

已有 Obsidian 和 Claude 的生产部署始终合并三个文件：

```sh
docker compose -f compose.yml -f compose.obsidian.yml -f compose.claude.yml up -d --build
```

首次启用时在服务器私密目录生成 `.claude.env`（权限 0600），包含随机生成的至少 32 字节 `CLAUDE_GATEWAY_KEY`。它仅供门户与执行器签名请求，不能作为浏览器登录凭据。不要提交该文件。生产镜像与代码按 PR 最新提交的全部 CI 成功后再部署。先停止安全采集定时器并等待相关 oneshot 完成，检查无额度重置或讲解生成任务，备份源码、镜像及数据库；健康检查和只读笔记挂载检查成功后恢复定时器。回滚恢复上一版镜像及对应 compose 配置，不覆盖用户新数据，不删除卷。

- `claude-home`：官方账号授权、配置、原生会话记录，仅 Claude 容器可见。
- `claude-state`：项目和会话目录 SQLite，仅 Claude 容器可见。
- `claude-workspaces`：用户项目文件，仅 Claude 容器可见。
- 门户只保留原有数据和只读笔记挂载，不挂载 Claude 账号或 Obsidian 私密配置。
- 执行器非 root、只读系统目录、无 Docker socket、无宿主目录挂载、无 host 端口；384 MiB 内存、总内存加交换 768 MiB、0.5 CPU、128 PID。实际大型项目可能需要增加资源。
- 内部控制网络只供门户与执行器通信，执行器另有出站网络访问官方服务和开发依赖。它不是恶意代码多租户沙箱，适用于岛主自己的任务。

门户逐次校验登录 cookie、写请求的同源 Origin 和 JSON 类型。内部请求含方法、路径、查询、正文摘要、时间和一次性 nonce 的 HMAC，执行器拒绝重放。没有跨登出继续可用的独立客户端令牌或长连接。终端输出采用带游标的短轮询，后台降低频率；断线从有界屏幕快照恢复。输入串行发送，失败后需手动重连，不自动重发不确定的指令。

只给子进程固定环境变量，不继承门户密钥、代理地址或本机 Claude 的 API 配置。不可修改的 managed settings 将 provider 限为 `anthropic`、登录方式限为 `claudeai`，关闭 Remote Control。工作会话通过启动参数 `--dangerously-skip-permissions` 默认跳过工具权限审批，登录终端不带此参数；独立容器的文件与网络隔离保持不变。

该参数是 Claude 进程的启动参数，不能靠向已打开的对话输入它来改变启动方式。升级前已经运行的终端需要先结束，再从会话列表重新打开（通过官方 transcript 恢复）；网页重连不会重新启动进程。部署前须确认没有运行中的终端，或由使用者明确同意中断后再重启执行器。首次启用可能出现官方模式确认，请在终端确认。

## 验证与依赖

- Go：匿名保护、同源检查、登录撤销、路由白名单、请求签名和正文上限。
- 真实 PTY 测试：并发互斥、输入去重、输出有界与断线恢复、归档、历史恢复、终止、路径逃逸防护、登录屏幕清理。
- Chromium / WebKit：官方登录流程模拟、项目、移动端输入、全屏、归档和退出。
- 容器内直接运行官方 CLI，检查未登录状态、provider 策略及 Remote Control 禁用；不消耗模型额度。

网页和桥接代码沿用本仓库 MIT。终端采用 MIT 的 [xterm.js](https://github.com/xtermjs/xterm.js)、[node-pty](https://github.com/microsoft/node-pty)，依赖许可保留在安装包中。官方 Claude Code 不是本仓库 MIT 的一部分，由镜像通过 npm 安装，遵循其[使用条款](https://code.claude.com/docs/en/legal-and-compliance)，未复制或发布用户凭据。

参考：[CLI 命令](https://code.claude.com/docs/en/cli-reference)、[托管设置](https://code.claude.com/docs/en/settings-reference)。
