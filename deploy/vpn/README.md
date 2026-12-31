# VPN 连接观察

栖站登录后打开 `/status/#vpn`。数据在服务端内存和当前页面中使用，连接快照不写入栖站数据库。页面后台暂停采样。展开「丢包检测和统计范围」可查看检测方法。

## 数据口径

- 一个条目对应 sing-box 的一条逻辑流，可能与其他流复用一个隧道。每次采样用同一 ID 和开始时间计算增量。首个样本、计数回退或间隔超过 8 秒时速率留空。断开操作只转发已列出的单个 UUID，应用可以重新连接。
- WebSocket 入口来自校验后的 Host。直连的 AnyTLS 和 Hysteria2 显示部署时配置的 TLS 域名。HAProxy 仅从受信 CDN 网段或本机 Tunnel 入口接收客户端地址。目标来自代理元数据及 sing-box 的协议识别，不解密网站 TLS。仅有 IP 时不做反向猜测。
- WebSocket 对同一隧道发送带随机标识的 Ping，统计最近 30 次回应的超时数。超过 4 秒计一次超时。中间代理、设备后台和 TCP 重传都会影响结果。不能将其视为第三方网站的 IP 丢包率。没有应答就不显示百分比。
- 浏览器可以发起 12 次经过当前栖站域名的 HTTPS 往返。每次要求原样返回随机标识，并用可信来源地址对照已配置的 VPS 出口；只对当前浏览器路径有效。
- 识别到目标域名的 443 连接可手动点「检测目标」。确认后当前浏览器在隔离窗口中向该站首页发送 6 次 HTTPS HEAD 请求。服务器按连接 ID 限定唯一允许访问的域名，不代发请求。检测不带 Cookie、来源页或原访问路径。任何正常返回的 HTTP 状态都计作收到响应。跨域跳转、浏览器限制和 4 秒超时都可能计入失败。测试遵循当前设备的分流规则，可能与所选连接走不同线路，无法用它证明原连接的丢包率。
- Windows FlClash 用户可以从已登录的页面下载并检查 PowerShell 脚本，运行 `./qizhan-vpn-probe.ps1 -Port 7890`。选用支持 UDP 的代理，脚本经本地 SOCKS5 发送 40 个带序号的数据报，3 秒内没有收到对应回包计为丢失。回执只与独占探测端口、时间匹配的测试连接关联。完全没有回包时不能区分 UDP 不受支持和全丢，保留未知。无需公开 UDP 测试端口。Shadowrocket 用户可用浏览器域名测试，手机没有提供的原始套接字统计留空。
- 旧入口只读监测专用后端端口上的活动 TCP 字节增量，不用公共 443 或内部环回的 RTT、重传数推算客户端丢包。旧连接自然结束后退出列表，备用路径同样只读。列表不包含 WireGuard、公共 HTTP 以及未接入采集器的其他服务。

## 部署

1. 用 `go build -o observer ./deploy/vpn` 构建宿主机进程。将二进制安装到 `/usr/local/lib/qizhan-vpn/observer`，安装同目录下的 systemd 单元。单元使用动态用户，组 10001 与 portal 容器一致。门户只读挂载运行目录，不能接触代理凭据、管理密钥或系统管理接口。
2. 以 root 身份在权限 0700 的私有工作目录创建 `controller` 文件，写入独立的强随机密钥，权限 0600。将其副本安装到 `/etc/qizhan-vpn/controller`。同目录的 `hosts.env` 设置 VPN_ENTRY 和 VPN_BACKBONE 为已有的域名。设置 VPN_STANDBY=1 时仅读取现有 TCP 连接，既不创建代理入口也不修改路由。启动 qizhan-vpn 服务，检查 Unix 套接字和页面。门户环境的 PORTAL_VPN_IPV4 和 PORTAL_VPN_IPV6 应为实际公网出口。
3. 完整模式适用于这里的 HAProxy 2.8 和 sing-box 1.14 拓扑。先备份现有配置。给 `configure.py` 设置 VPN_PROBE_IP 为私有部署使用的公网 IPv4，在私有工作目录运行。只会生成 `core.json` 和 `haproxy.cfg`，都包含敏感信息。检查差异、验证 HAProxy 配置和运行时凭据路径下的 sing-box 配置。保留原来的订阅、认证、证书和私网阻断。仅允许代理内部将出口自身 IPv4 的 UDP 16110 至 16125 路由至环回探测器。
4. 在允许 VPN 短暂重连时，替换 qizhan-extra-proxies 的配置并重启该单元，移除 VPN_STANDBY 并重启 qizhan-vpn。检查本机 16109 需要认证、16100 的 /ready 成功以及 Unix 套接字的连接列表。最后替换 HAProxy 配置并平滑 reload。保留旧后端作为备用。使用独立客户端检查每条线路，避免断开用户的会话。
5. 回滚时先恢复 HAProxy 并平滑 reload，然后恢复原始 sing-box 配置并重启该单元，最后恢复只读模式。全程保留现有 Compose 覆盖文件和持久卷。

## 验证

运行 `go test -race ./...` 和 `python3 -m unittest discover -s deploy/vpn`。CI 使用 `node tests/vpn.mjs` 在 Chromium 与 WebKit 验证桌面和手机布局、登录保护、授权范围、断开确认、筛选与离线提示。

## 直连质量历史

独立的 `qizhan-link.service` 只读取主机计数器，并对配置的本机 IPv4 入口做低频 TLS 和 QUIC 握手。它不依赖连接观察器是否接管流量，不转发用户连接。可在备用模式下运行。开启后访问已登录的 `/status/#vpn`。

- 每 10 秒读 ENA 带宽、每秒包数、连接跟踪超限、TCP 段和重传、监听队列丢弃、UDP 接收错误以及 sing-box 的内存和节流计数。首样本、计数器回退或采集中断不计算跨间隔增量。AWS 的超限计数包含排队和丢弃的包。详见 [ENA 指标](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/monitoring-network-performance-ena.html)和 [cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html)。
- 每约 2 分钟握手一次。TCP 443 和 8443 校验证书，UDP 8443 执行 QUIC 握手和 Ping 回包。客户端可选，使用独立的 sing-box 进程按现有 FlClash 配置对五种直连节点各做一次 HTTPS 204 校验。该测试涉及外部 gstatic 站点的可用性。失败时先对照同一时间的握手结果和服务器自测。
- 历史存在采集器私有 SQLite 文件。1 小时、24 小时、7 天、30 天依次保留 60 个 1 分钟、96 个 15 分钟、84 个 2 小时、120 个 6 小时时间格，含当前未结束的一格。时间格内超限和节流记录增量合计，CPU 与进程内存记峰值，主机可用内存记最小值。探测保存成功数、总次数、成功耗时之和及单次最高耗时。单次成功耗时达到 2 秒时，时间线将标出慢响应。采集器不保存访问地址、用户 IP 或凭据。
- 只有数字摘要目录以只读方式挂入 portal。数据过期时隐藏实时读数。未部署采集器时原连接面板可独立使用。

### 可选部署

1. 两端均需 Linux、Python 3.12 和 systemd。将本目录的 link_health.py、link_probe.py 安装到主机 /usr/local/lib/qizhan-link，使用 link-requirements.txt 把依赖安装到其 deps 子目录。确认 /usr/sbin/ethtool 可用。创建 /etc/qizhan-link.env，设置 LINK_NIC、LINK_IP、LINK_HOST，分别为主网卡名、HAProxy 在该机的监听 IPv4 和证书域名。服务使用非特权动态用户和 portal 组 10001。安装并启动同名服务单元后再启动 portal。若之前由 Docker 创建了空的绑定目录，先检查并处理该空目录，避免影响已有挂载。
2. 需要独立外部测点时，在目标电脑的 WSL 将 link_probe.py 和相同依赖安装到 ~/.local/lib/qizhan-link 和其 deps 目录。将 qizhan-client-probe.service 和同名 timer 安装到 ~/.config/systemd/user。在权限 0600 的 ~/.config/qizhan-link.env 配置 LINK_IP 为公网 IPv4，LINK_HOST 为证书域名，LINK_PROFILE 为本地 FlClash config.json 路径，LINK_CORE 为受信的 sing-box 可执行文件绝对路径，LINK_SSH 为已验证主机指纹的 SSH 别名。实际节点密码仅由本地兼容内核读取，临时配置使用私有 tmpfs 目录。不会切换桌面客户端的节点或路由。
3. 服务器 /var/lib/qizhan-link-inbox 需归 SSH 上传用户所有，组 10001，权限 2750。建议为常驻上传使用专用低权限用户。客户端经 SSH 批量模式原子发送时间戳和数字测量，不传订阅或密钥。启动用户计时器后，连接中断时最多留存 720 轮，恢复后按时间去重并补传 24 小时内的记录。WSL 关机时没有采样。该外部测点仅代表它所在的网络。
4. 停止采集可分别停用用户计时器与主机采集服务。停止探测不会更改节点配置。卸载时需单独处理采集器的历史数据库和工作站待传记录。部署前可运行 `python3 -m unittest discover -s deploy/vpn`、Go 测试和 `node tests/vpn.mjs`。

### WSL 与 FlClash 共存

若 WSL 镜像了 FlClash 的 TUN 默认路由，可在工作站探针的服务环境中设置 `LINK_PHYSICAL_ROUTE=1`。每次采集从 Linux 的 IPv4 默认路由选择网卡，排除使用 198.18.0.0/15 网关的测试网段与已断开的接口。TLS、QUIC 和临时 sing-box 出站都绑定该网卡。缺少匹配路由时跳过本轮并报告探针不可用，不改动系统路由、FlClash 或定时上报的 SSH 路径。此选项仅适用于已确认网关和路由布局的工作站，默认关闭。该测点无法代替手机蜂窝网络实测。

### Cloudflare 回源

将 `origin_metrics.py` 和 `link_health.py` 一起部署到现有 qizhan-link 服务的脚本目录。仍以动态低权限用户运行，无需公开监控端口。服务每 10 秒读取两路独立数据。只发布聚合读数与 Tunnel 机房代码，实时快照沿用已有登录校验，不保存套接字标识、请求路径或来源地址。时间范围选择仅影响直连历史。

- 普通橙云使用 `ss` 的 TCP 443 连接快照，按 HAProxy 的 `/etc/haproxy/portal-cloudflare.lst` 过滤，包括站点和代理流量。RTT 取已建立连接的平滑往返时间。速率和重传为两次快照中均出现且计数未回退的套接字增量，短连接可能未计入。
- Backbone 只从本机 `127.0.0.1:20241/metrics` 读取 cloudflared QUIC 连接和当前机房，忽略已断开的旧机房。超时和乱序均可能计入判丢。进程或连接重建时重新建立增量基线。指标缺失、格式不符或非 QUIC 模式下不推算缺失值。
- 所有速率均以 VPS 视角显示。RTT 和计数仅覆盖回源段，无法推算客户端到 Cloudflare 或 Cloudflare 跨机房链路的丢包率。
