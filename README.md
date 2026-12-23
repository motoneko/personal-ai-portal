# 栖站 · Personal AI Portal

一个域名下的轻量个人 AI 工作空间。Go + SQLite + React + Animal Island UI，独立容器部署，与已有 Sub2API 共存，保留客户端的 `/v1` 地址。

![桌面主页](docs/home-desktop.png)

前端直接采用 [Animal Island UI](https://github.com/guokaigdg/animal-island-ui) 官方组件，并遵循其 [官方 skill](https://github.com/guokaigdg/animal-island-ui/blob/main/skills/animal-island-ui-style/SKILL.md)。图标使用 `naive-icons`；设计与许可证说明见 [docs/UI.md](docs/UI.md)。

## 功能与路由

| 路径 | 功能 |
| --- | --- |
| `/` | 岛屿导航主页、白板/量化/笔记/聊天入口、最近内容、Sub2API 入口 |
| `/chat/` | 模型选择、连续对话、Markdown 回答、聊天历史、提示词收藏 |
| `/translate/` | 自动识别语言；中文译为英文，其他译为中文，支持指定目标语言 |
| `/tools/` | JSON 格式化/压缩、时间戳转换、逐行文本对比、二维码生成/下载 |
| `/draw/` | 多项目协作白板、实时绘画、分享与旧 Drawnix 入口 |
| `/quant/` | 已登录用户的量化研究工作台 |
| `/notes/` | Obsidian 只读目录、全文搜索和 Markdown 阅读（云端账号需另行连接） |
| `/read/`、`/lab/` | 已下线，跳转到 `/notes/`；历史记录保留 |
| `/status/` | 实时上下行、带宽上限与占用比例、内存、负载、磁盘与服务健康 |
| `/quota/` | 接入现有额度服务，显示账号 5 小时/7 天剩余额度 |
| `/portal-login/` | 个人空间独立登录 |
| `/portal-api/` | 个人站内部接口 |
| `/portal-assets/` | 个人站静态资源 |

`/v1/*`、`/api/*`、`/admin/*`、`/login`、`/assets/*` 及其余已有路径仍由原应用提供。本项目不移动或修改 Sub2API 的数据库与程序。个人站账号与 Sub2API 账号独立。

## 部署

需要 Docker Compose，以及已经提供 HTTPS 的反向代理。生产环境默认单个所有者，不是多人 SaaS。

```sh
git clone https://github.com/motoneko/personal-ai-portal.git
cd personal-ai-portal
cp .env.example .env
chmod 600 .env
# 编辑 .env：设置域名、强随机登录密码、模型密钥和 Docker 网络名称
# 生成密码可使用：openssl rand -base64 30
docker compose up -d --build
```

容器仅绑定 `127.0.0.1:8090`，默认限制 160 MB 内存。前端构建工具和 Go 编译器只存在于构建阶段；运行镜像使用 scratch，非 root，无 shell、无 Docker socket。

| 环境变量 | 含义 |
| --- | --- |
| `PORTAL_ORIGIN` | 完整 HTTPS 来源，例如 `https://portal.example.com`，不要加尾部 `/` |
| `PORTAL_PASSWORD` | 至少 10 字符的强随机空间密码；只存在于服务端 |
| `PORTAL_API_KEY` | 上游模型密钥；不会下发到前端 |
| `PORTAL_MODEL` | 默认文本模型，默认 `gpt-6.1-sol` |
| `PORTAL_IMAGE_MODEL` | 图片生成模型，默认 `gpt-image-1`，需上游支持 |
| `UPSTREAM_URL` | Sub2API 内网地址，不带 `/v1` |
| `QUOTA_URL` | 现有只读额度服务内网地址 |
| `PORTAL_NETWORK` | 已存在的 Docker 网络名称 |
| `PORTAL_SECURE_COOKIE` | 生产保持 `true`；本机 HTTP 开发可设为 `false` |
| `PORTAL_DB` | SQLite 路径，容器默认 `/data/portal.db` |
| `HOST_PROC` | 主机 `/proc` 的只读挂载路径，默认 `/host/proc` |
| `PORTAL_NETWORK_INTERFACES` | 可选，逗号分隔的主网卡名称；默认选择 IPv4/IPv6 默认路由网卡 |
| `PORTAL_NETWORK_PROFILE` | 可选规格参考，支持 `aws-t3.micro`、`aws-t3.small`；未设置时需在状态页填写实际带宽上限 |

模型发现使用 `GET /v1/models`；文本生成使用 `POST /v1/responses`，发送 `store:false`；图片使用 `POST /v1/images/generations`。实际模型可用性、图片能力和计费由上游账号决定。前端展示完整生成结果，等待期间发送 JSON 空白心跳，避免代理空闲超时；最多同时执行两个生成任务。

### 服务器带宽

状态页每 2 秒更新服务器主网卡的接收/发送速率，显示 Mbps 与 KiB/s、MiB/s，按上下行各自的上限计算占用比例；提供最近 5 分钟趋势。采集在原 Portal 进程内完成，不增加容器，不主动测速。历史最多保留 150 点，重启后重新积累；页面隐藏或离开后停止轮询，采集失败和连接中断不会冒充零流量。

使用已有只读 `/proc` 挂载读取 `/host/proc/1/net/dev` 和默认路由，避免 `/proc/net` 指向容器自身网络命名空间；Docker 网桥、veth、回环不重复计入。采集范围包含主网卡的公网与私网流量。网卡切换、计数器重置或采样间隔异常会重新建立基线，不产生异常峰值。[Linux 网络计数说明](https://man7.org/linux/man-pages/man5/proc_pid_net.5.html)

带宽上限必须来自实例规格或实际套餐，不使用虚拟网卡连接速率、观测峰值冒充上限。未配置时显示「未设置」，不计算占用比例。已登录的主人可在状态页保存上下行上限（Mbps）或恢复实例规格；设置只影响展示计算，持久保存于 SQLite，不修改网络限速。接口为 `GET/PUT/DELETE /portal-api/status/network`，写入沿用来源校验，匿名请求无权读取。

`PORTAL_NETWORK_PROFILE=aws-t3.small` 适用于当前新实例：基准 128 Mbps、最高突发 5 Gbps。旧实例配置 `PORTAL_NETWORK_PROFILE=aws-t3.micro` 选择已核实的 AWS t3.micro 规格：上下行各有 64 Mbps 基准、最高 5 Gbps 突发，页面同时显示占上限与占基准的比例。突发依赖网络 I/O 积分与网络条件，不能视为持续可用速度；调整实例或套餐后同步更新配置。此配置不访问 AWS 凭据或 CloudWatch。[AWS 实例规格](https://docs.aws.amazon.com/ec2/latest/instancetypes/gp.html#gp_network)、[上下行及突发规则](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html)

`go test -race ./...` 覆盖主机计数器选择、速率换算、重置/换卡、并发读取、历史上限、鉴权与配置持久化。CI 的 `node tests/bandwidth.mjs` 使用独立临时 `/proc` 样本，验证真实采集接口、占用比例、上限编辑、异常恢复、后台停轮询及手机布局。

登录后可在[服务状态的 VPN 连接区](deploy/vpn/README.md)查看入口与目标、实时上下行、连接质量，按需断开单条连接。速率、隧道心跳、浏览器域名往返和 UDP 丢包各自独立显示。

### HAProxy 集成

启用全站私密入口时，在 `.env` 设置 `PORTAL_PRIVATE_UPSTREAM_UI=true`，先部署门户并确认健康，再执行 `sudo python3 deploy/security/private_site.py /etc/haproxy/haproxy.cfg`。脚本备份并验证现有配置，将此域名的网页交给门户认证后转发；`/v1`、`/v1/` API 和已有专用传输路由保持原后端。Sub2API 自身的登录验证继续保留。回滚时同时恢复环境配置和 HAProxy 备份，保留所有数据卷。其他代理布局须实现相同的路径排除，不能将 `/v1` 转到门户。

先确认已有前端定义 `sub2api_host` ACL，并存在 `use_backend sub2api_app if sub2api_host`。检查脚本后执行：

```sh
sudo python3 deploy/configure-haproxy.py /etc/haproxy/haproxy.cfg
```

脚本会备份配置、添加精确首页和独立路径分流，验证配置后平滑 reload。既有订阅/WebSocket 等路由不被覆盖。HTTP 个人站入口跳转 HTTPS，支持 Cloudflare 通过 `X-Forwarded-Proto` 传递原始协议。请确保入口代理正确设置该头。

其他 HAProxy 布局应人工参考脚本调整，不能直接覆盖整个现有配置。更换上游版本时先确认新路由未与这些路径冲突。

### 额度服务契约

额度服务需提供 `/health` 和 `/api/accounts`。后者返回：

```json
{
  "accounts": [{
    "id": 1, "name": "Example", "platform": "openai", "status": "active",
    "fiveHourRemaining": 75, "fiveHourResetAt": "2026-11-18T12:00:00Z",
    "sevenDayRemaining": 50, "sevenDayResetAt": "2026-11-23T00:00:00Z",
    "usageUpdatedAt": "2026-11-18T09:00:00Z"
  }],
  "generatedAt": "2026-11-18T09:00:00Z"
}
```

未知额度使用 `null`，不要伪造 0。未部署额度服务时，该模块会明确显示不可用，其余功能正常。项目不直接读取 Sub2API 数据库，也不包含其凭据或第三方看板源码。

## 数据与安全

- 全站页面、模块导航和模块资源均需登录；匿名请求仅显示独立的通用登录页，session 接口只返回登录状态。登录页与私密应用分别打包，退出登录会清除其他标签页的模块展示。
- PBKDF2-SHA256 验证空间密码，随机会话 token 只以哈希存储；Cookie 为 HttpOnly、Secure、SameSite=Strict，七天过期。
- 写操作检查完整 Origin 和 JSON 内容类型；登录全局限制为每分钟十次，生成限并发。
- 工具箱输入不上传；AI 输入会发到配置的上游。聊天在成功回复后自动保存。Obsidian 笔记不发送给 AI，不提供写入接口。
- SQLite、图片存在独立 named volume；base64 图片保存到私有图片接口。外部图片 URL 的有效期由上游决定。
- 网页作品只在带 sandbox 的 iframe 内预览，禁止网络请求、表单提交和同源权限；下载 HTML 后在外部打开不再受站点预览限制。
- 只读 `/proc` 用于采集主机负载、内存和运行时间；不挂载 Docker socket。磁盘指数据卷所在文件系统。服务响应时间不是模型生成速度。
- 模型响应按文本呈现，避免把不可信 HTML 直接注入站点。
- 图片文件在删除收藏时不会自动清理，以免删掉其他收藏引用；应定期管理容量并备份数据卷。

此项目默认小规模个人使用。已有系统的直接端口暴露、Cloudflare 策略及 Sub2API 账号权限应由站点所有者自行维护。

## 开发与测试

需要 Go 1.27 和 Node.js 24：

```sh
npm ci
npm run build
go test ./...
PORTAL_PASSWORD='replace-with-a-long-dev-password' \
PORTAL_ORIGIN=http://127.0.0.1:8090 PORTAL_SECURE_COOKIE=false \
PORTAL_LISTEN=127.0.0.1:8090 PORTAL_DB=/tmp/portal-dev.db go run .
```

浏览器测试需要 Chromium：

```sh
npx playwright install --with-deps chromium
PORTAL_TEST_PASSWORD='replace-with-a-long-dev-password' npm run test:ui
```

测试覆盖首页导航、移动端布局、四种工具、登录/退出、聊天持久化、提示词、笔记阅读/搜索/访问隔离、旧路由跳转、状态/额度展示和文本转义。浏览器测试使用 mock 模型请求，避免 CI 产生费用；部署后应另做真实上游 smoke test。测试会在指定实例创建记录，只对测试实例运行。

## 备份、更新与回滚

```sh
# 暂停个人站后备份 SQLite、图片和会话，避免 WAL 拷贝不一致
docker compose stop portal
container_id=$(docker compose ps -aq portal)
docker cp "$container_id:/data" ./data-backup
docker compose start portal
# .env 单独备份到受保护的位置，不提交到 Git

# 更新
git pull --ff-only
docker compose up -d --build
```

回滚个人站时，可重新部署旧版本镜像；若需要完全恢复原入口，将 HAProxy 备份复制回原路径，执行 `haproxy -c -f /etc/haproxy/haproxy.cfg` 后 `systemctl reload haproxy`。不要使用 `docker compose down -v`，它会删除个人站数据卷。

改密码后需要撤销既有会话时：停服务，备份数据库，使用 SQLite 执行 `DELETE FROM sessions;`，再启动服务。

## 开源

MIT License。界面与服务端为独立实现，通过公开兼容 API 与 Sub2API 集成。运行配置、密钥、账号数据、证书和生产备份均不属于仓库内容。

## 协作白板

`/draw/` 提供多项目、多白板管理，使用 [Excalidraw 0.18.1](https://github.com/excalidraw/excalidraw) 的 MIT 开源画布，外围沿用 Animal Island UI。SQLite 与 WebSocket 协作服务在原 Portal 容器内运行；不新增数据库、外部协作云服务或公网端口。首页和导航均可进入。

- 主人可新建、重命名、删除项目和白板，分享整个项目或单张白板；链接可选只读/可编辑、1/7/30 天或长期有效，随时撤销。
- 项目分享涵盖之后创建的白板，可编辑的项目访客可新建白板；单白板链接只允许访问指定白板。访客不需要站点密码，也看不到私人站点导航。
- 双向 WebSocket 同步笔迹、图形、文本、图片和参与者指针。按元素 version / versionNonce 合并，保留删除标记；事务提交后才广播并确认。没有整张画布的定时覆盖写入。断线重连拉取快照并合并本页待发送修改，状态栏明确区分离线与已保存；未同步内容仅在当前页面内存中，离开前可导出 `.excalidraw` 备份。
- 连续落笔按最多 20 Hz 的节流窗口发送，不等待停笔；最多一批修改等待确认，慢网络下合并为最新版本，抬笔后的最后版本仍会送达。图片上传期间重连也会继续发送。接收远端更新或确认前，会先捕获尚未触发画布回调的本地修改，避免遗漏最后一个点。实际协作延迟取决于双方网络及服务器确认时间。
- 支持系统全屏；不支持 Fullscreen API 的浏览器使用页面全屏。手写笔自动识别，也可手动切换笔模式；原生 Pointer Events 的压力和触控行为交给 Excalidraw。自动化覆盖模拟笔压力及平板尺寸，真实 Apple Pencil 的手感、系统手势仍需 iPad 实机验证。
- 项目、白板、分享弹窗和状态栏的操作按钮统一为 44px 高、14px 字号、16px 水平内边距；全屏保留设备安全区。手写笔模式的外部按钮随画布内部状态保持一致。
- 链接凭据在 URL fragment 中，通过 POST 换成限定该分享路径的 HttpOnly Cookie；日志不会接收 fragment。服务端仅存密钥/会话哈希，逐次验证权限，并在写事务中再次校验撤销、到期和删除状态。匿名访问只显示通用分享入口；不会暴露私人导航、笔记或其他项目。
- 删除项目/白板采用逻辑删除：从列表隐藏并阻断访问，数据库内的历史数据仍保留，永久清理需另行处理。
- 分享撤销会断开已有连接。账户退出使主人连接失效；会话检查及重连会清除失效页面中的画布。所有私密页面、分享数据和资源均 `no-store`，不加入 PWA 离线缓存。

资源边界适配当前小服务器：最多 100 个项目、每项目 200 张白板、总共 1000 张；每张白板的图形数据 4 MiB / 10000 个元素，图片合计 16 MiB。单图支持 PNG/JPEG/GIF，建议不超过 1.3 MB；超限会明确提示并保留导出入口。最多 8 个在线房间、每房间 16 人、总在线 32 人，慢连接及全局发送队列有内存上限。不要关闭仍显示“未同步/离线”的页面。

代理须转发 `/draw/`、`/board-assets/`、`/whiteboard/`、`/portal-api/boards/` 并支持 WebSocket Upgrade。现有生产 HAProxy 已将该域名的非 `/v1` 请求送至 Portal，且设置了 tunnel timeout，无需变更 `/v1` 或 `/quant/`。独立部署的旧路径白名单需要加入上述新前缀。

画布与字体全部自托管。构建中对锁定的 Excalidraw 版本做一处明确转换，去除字体 CDN 回退地址，避免共享页面产生外部字体请求；若上游实现变化，构建会失败并要求重新审核。字体原始版权/许可元数据未修改，许可见 `docs/Excalidraw-LICENSE`、`docs/Excalidraw-FONT-LICENSES.txt` 和构建产物 `boards/licenses.txt`。可修补的 lodash-es / nanoid 间接依赖通过限定范围的 overrides 更新，`npm audit` 当前为零。

`go test ./...` 覆盖权限隔离、事务内撤销、双向更新、删除合并、持久化和图片约束；`node --test tests/board-connection.mjs` 用确定性时钟检查连续输入、发送速率、慢确认、重连和最终版本。`npm run test:boards` 在 Chromium 中检查双方同时未抬笔时已收到多次笔迹增长、导出持久化、原生笔压力、笔模式下触摸不落墨及分享权限。`node tests/boards-tablet.mjs` 在 WebKit 的 iPad 模拟环境检查双向持续绘画、横竖屏全屏实际覆盖范围、按钮尺寸、触摸与重载持久化。旧 Drawnix 测试继续运行。WebKit 模拟不能替代真实 Apple Pencil 的压感、手掌接触与系统手势验收。

## 原 Drawnix 白板

`/draw/?legacy=1` 保留原有开源 [Drawnix](https://github.com/plait-board/drawnix)，在浏览器中运行，和 Portal 共用容器。编辑器单独打包、按页面加载，不增加首页的脚本体积。支持思维导图、流程图、自由绘画，以及上游的导入导出功能。

登录后读取私人白板；点击“保存到小岛”将当前白板保存在服务器 SQLite 中，换设备登录后可以继续。当前提供一张持久白板，保存是手动触发的；请避免多设备同时覆盖编辑。离开前有未保存修改会触发浏览器提醒。单张白板保存上限 1.5 MB（包含内嵌图片）；大型白板可通过 Drawnix 菜单导出 `.drawnix` 备份。

已有部署可运行 `sudo python3 deploy/enable-drawnix.py /etc/haproxy/haproxy.cfg` 更新路由（自动备份、检查并重载）。

代理需将 `/draw` 和 `/draw/` 前缀转发到 Portal；`/v1` 和 Sub2API 路由保持原配置。`/draw/editor` 需要登录且只允许本站嵌入。

Obsidian 官方同步的只读接入与部署见 [方案](docs/OBSIDIAN.md)。已启用同步的部署请始终合并 `compose.yml` 与 `compose.obsidian.yml`，保留只读笔记挂载。

## 登录防爆破与邮件告警

支持 Fail2Ban 按登录失败日志封禁、可信代理真实 IP 识别、持久封禁、SMTP 告警队列及全局邮件冷却。该功能需在主机安装 Fail2Ban 并配置 SMTP，单独启动 Compose 不会自动安装或启用邮件通道。详见 [部署与维护说明](docs/SECURITY-LOGIN.md)。

## 主屏幕版与听笔记

`/ios/` 提供 PWA 安装指引，无需 Apple 开发者账号或定期续签。Obsidian 笔记支持按章节调用 Sub2API 生成讲稿，再由独立语音侧车调用MiniMax speech-2.8-hd 播报男声 并生成 MP3，保留英文技术术语（需另配MiniMax 密钥）。播放器支持进度记忆、倍速及兼容设备上的锁屏控制。详见 [使用、隐私、资源限制和部署](docs/LISTENING.md)；真实 iPhone 后台行为仍需真机验证。

## 访问与安全记录

`/security/` 提供仅登录后可用的访问、安全事件、登录验证记录与全球来源地图。访问记录来自 HAProxy 的专用脱敏日志，约每分钟同步；认证结果由应用直接写入。保留最近 30 天、最多 200,000 条，支持时间、事件类型、精确 IPv4/IPv6 筛选及分页。入口日志不保存原始 URI、查询参数、请求正文、Cookie、Authorization 或密码；未知入口只保留分类。登录限流与密码错误分开统计，疑似路径扫描不等同于已成功攻击。

部署后在主机运行 `sudo sh deploy/security/install-observatory.sh`，会验证并追加 `/security/` 路由、可信 Cloudflare IP 解析规则、脱敏日志、采集与定位库更新定时器。须保留原先的 Cloudflare 网段文件和 portal 的可信代理配置。首次部署前通过 `haproxy -c` 验证完整配置，保留备份。仅接入当前域名；Cloudflare 在抵达源站前拦截的请求不在本页范围内。

地图使用 Leaflet（BSD-2-Clause）、world-atlas / Natural Earth（ISC / 公有领域）与 topojson-client（ISC）；底图随前端打包，不调用外部瓦片服务。IP 定位使用本地 DB-IP City Lite（CC BY 4.0，页面附署名链接），每月更新；地点为近似出口位置。数据库保存在 portal 数据卷的 `security/city.mmdb`，不提交仓库。无法定位的 IP 会保留在表格中。访问统计从采集启用后开始，可用的旧认证日志会一次性导入，无法补回未采集的历史访问。

通过 `systemctl status portal-audit.timer portal-geoip.timer` 查看定时器；页面显示最近同步时间，便于发现采集停止。新增文件见 `deploy/security/{observatory_proxy.py,collect-audit.py,update-geoip.py,install-observatory.sh}`。


## 额度 Reset 与次数

额度看板 `/quota/` 支持通过 Sub2API `POST /api/v1/admin/openai/accounts/:id/reset-quota` 消耗 OpenAI OAuth 账号的 1 次 Reset credit，执行真实额度重置。每张卡片显示实时查询到的可用 Reset 次数，以及自本功能接入后从栖站成功执行的累计次数；该累计不包含在 ChatGPT 或 Sub2API 后台执行的历史重置。具体恢复窗口以上游返回为准。没有可用次数、查询失败或上次结果待确认时禁用按钮。

在服务器私密 `.env` 配置 `PORTAL_QUOTA_ADMIN_KEY`。使用 Sub2API 的受限管理密钥，只授权 OpenAI OAuth 账户的 `openai.quota.read` 和 `openai.quota.reset`，建议限制为门户所在内网来源。密钥只在服务端使用；门户只返回额度、次数等白名单字段。已有只读额度服务仍用于列出账号，不增加数据库写权限。受限密钥的额度查询不会触发自动消耗 Reset 的任务。

确认弹窗明确提示消耗 1 次，后端执行前重新核实可用次数。SQLite `quota_resets` 保存成功记录、请求编号和执行状态，重复请求不会再次消耗。同账号并发执行会被阻止。用户关闭页面不会中断已开始的操作。网络超时、异常成功响应或服务重启中的未完成操作标为结果待确认，暂停再次 Reset；需核对 Sub2API 的审计记录与实际额度后由维护人员确认，避免盲目重试。失败不计入成功次数，未知结果也不冒充成功。

验证使用模拟上游接口，不消耗生产 Reset credit。生产部署使用 `compose.yml` 与 `compose.obsidian.yml`；替换门户前先停止 `portal-audit.timer` 并等待采集任务结束，健康检查通过后恢复定时器，避免主机采集程序与 SQLite 启停重叠。

### Sub2API return navigation and Codex asset revalidation

When `PORTAL_PRIVATE_UPSTREAM_UI=true`, the existing authenticated proxy injects
`/portal-assets/sub2api-return.js` into upstream HTML. Its small, accessible
“返回栖站” link lives outside the Sub2API application root in a Shadow DOM,
so SPA navigation, upstream CSS and replacing the upstream Docker image do not
remove it. The portal owns this integration; no Sub2API source or image patch is
needed. JSON, streaming/API responses and `/v1` routing are unchanged. The script
requires a portal session and is absent from anonymous login pages.

Content-hashed Codex assets may use `private, no-cache` and ETag revalidation
through the gateway. Authentication still precedes every 304; documents, APIs,
service workers and conversations stay `no-store`. After both portal and relay
images pass CI, run `sudo python3 deploy/security/remote_cache.py` on the proxy
host to permit this narrowly marked revalidation policy through HAProxy. It
checks the existing three cache rules, makes a private backup, validates the
configuration and gracefully reloads; failures restore the previous file.
The existing public-font immutable policy and every routing rule are preserved.

AI 翻译复用现有 Sub2API 配置。已有部署升级时运行 `sudo python3 deploy/security/translation_route.py`，在校验并备份 HAProxy 配置后加入翻译路由。

### 笔记续读、目录与网页翻译

登录后回到 `/notes/`，当前浏览器会打开上次阅读的笔记，恢复阅读模式和正文段落。滚回顶部使用导航栏会保留上次的正文位置。笔记前方增删段落时会在附近匹配原文，找不到时按原段落序号或滚动距离恢复。上次的笔记已移出目录时会尝试最近读过的其他笔记。直接指定笔记或章节的链接优先。

最近 100 篇的进度保存在本地浏览器中，只记录路径和段落的摘要值、阅读模式和位置。更换设备、清除网站数据或禁用本地存储后，进度无法沿用。

目录默认停靠在正文旁，可单独滚动。拖动标题可悬浮，拖动边缘可调整大小，点「目录布局」可重新停靠或还原。阅读模式和手机阅读时，点击左下角的书本图标即可展开目录。

点击笔记正文或问答里的外链会弹出只读浏览器。拖动标题移动窗口，拖动边缘或角落调整大小。笔记与网页可独立滚动。在宽度至少 960 像素的窗口中，点击「并排阅读」可将笔记放在左侧、网页放在右侧，点击「恢复悬浮」返回原窗口。

也可以点正文工具栏的地球图标输入网址。默认的「网页」视图保留站点布局、图片、字体、目录、表格和代码样式。切换到「阅读」可使用栖站排版阅读正文。若样式表都无法加载，会自动回到阅读视图。选中文字后右键选择「AI 翻译」，手机可点「翻译选区」。译文窗口展开后，继续在网页或阅读视图划词即可自动翻译，收起或关闭窗口后恢复手动触发。翻译使用栖站原有翻译服务，只发送选中的文字和目标语言。默认中文译为英文，其他语言译为中文，可切换语言或复制译文。

翻译侧栏默认靠右，拖动分隔条即可调整宽度，也可聚焦分隔条用方向键微调。点击「译文布局」可选择左右嵌入、自由悬浮或恢复默认布局。拖动标题可直接移出侧栏，悬浮后拖动边缘或角落调整大小。「收起译文」会保留结果，点「展开译文」继续查看。窄屏默认从底部展开，可拖动顶边调整高度。浏览器分别记住宽屏和窄屏的布局，不保存选区和译文。

打开网页时，服务器按需读取公开的 HTTP 或 HTTPS 页面和静态资源。每次连接和重定向都检查目标地址，只接受标准端口，最多 4 次重定向，单个文件上限 2 MiB。服务器不会转发登录凭据。隔离的预览窗口只运行栖站的交互脚本，支持链接、文档标签和部分菜单。站内搜索、动态应用、登录和 PDF 请点「打开原网页」。浏览历史和静态资源缓存随弹窗关闭而释放。

### 笔记旁的 AI 问答

打开 `/notes/` 中的一篇笔记，右侧的「问问这篇笔记」会在发送问题时
通过现有 Sub2API Responses 接口附上当前笔记。支持选中正文提问、连续追问、
Markdown、公式、代码和 Mermaid 图表显示。点击「新对话」可另开一条对话，
标题栏的「对话列表」可切回之前的问答、草稿和引用。消息区右侧的每条短横线
对应一次提问，悬停或键盘聚焦可预览，点击或按 Enter 跳到该问题。

每篇笔记的对话在当前页面内独立保存，刷新或退出登录后清除；请求携带最近
10 轮消息。后端沿用笔记库的只读、隐藏文件和符号链接限制，只读取指定笔记，
不自动扫描其他笔记或访问附件/外部链接。超过 120 KB 的正文截取开头并在页面
提示；选中的最多 3000 字可额外提供后面段落。密钥留在服务器，浏览笔记不会
自动调用模型，生成请求使用 `store: false`。

默认优先使用正文右侧的空余空间。放不下时可展开悬浮窗，默认宽 520px，
随屏幕调整。拖动标题可移出分栏，拖动边缘或四角调整大小。点击「窗口布局」
可选择自动、自由悬浮、左侧嵌入、右侧嵌入，调整宽高或恢复默认布局。
手动嵌入时正文会随分栏调整，窄屏自动切换为悬浮窗。浏览器只保存布局偏好。

正文中的公式可拖选、点击或用 Enter/空格选中。点击 Mermaid 图表或「引用图表」
可引用整张图。跨段选择也会保留完整 LaTeX 和 Mermaid 源码，超出 3000 字会提示
缩小范围。发送前可预览，发送后点开「引用的正文」查看。图表无法渲染时显示源码。

“正文最大宽度”可输入任意有限数值（最小 560px），不再限制为 1320px。
开启“不限制正文宽度”可铺满可用区域；阅读模式会为更大的自定义宽度扩展阅读区域，
宽屏仍为聊天栏保留独立空间，小屏不产生横向页面滚动。设置保存在当前浏览器。

## Claude 遥控台

`/claude/` 可通过栖站登录，在 VPS 的独立工作区使用官方 Claude Code：官方账号登录、多项目和历史会话、原生权限审批、手机快捷键及全屏。不提供设备注册或外部客户端接入，不经过 Sub2API 或本机模型代理。配置、隔离和部署见 [Claude 遥控台](docs/CLAUDE.md)。启用后部署须同时使用 `compose.yml`、`compose.obsidian.yml` 和 `compose.claude.yml`，保留全部数据卷。

服务状态页每 30 秒刷新主机与已配置服务，带宽每 2 秒刷新；隐藏页面暂停请求。健康检查并发执行、每项最多 4 秒且不跟随重定向，只访问内部健康接口，不消耗模型额度，也不表示模型账号、设备连接或 Obsidian 同步正常。迁移或扩容后应同步核对 `PORTAL_NETWORK_PROFILE`；界面的手动上限仅用于比例显示，不实施限速。
