# 量化工作台接入

`/quant/` 经门户会话认证后代理到独立 `quant-platform:8501` 服务。
页面、静态文件、下载、上传与 WebSocket 握手均需有效登录；非只读请求与 WebSocket 要求同源 Origin。门户凭证与其他服务的 Cookie 不传给量化服务，只透传 Streamlit 的 XSRF Cookie。

量化服务来自 https://github.com/motoneko/quant-platform ，保持独立 GPL-3.0 仓库和容器。门户通过 HTTP 集成，不内嵌其代码。按该仓库 compose.yml 部署到同一个 Docker 网络，然后部署本门户。

`QUANT_URL` 默认 `http://quant-platform:8501`。生产 compose 显式配置。HAProxy 的三组 portal_path ACL 均加入精确 `/quant` 和前缀 `/quant/`；使用现有个人站后端。保留 WebSocket Upgrade，超时后客户端会重连并重新验证会话。

已建立的 WebSocket 不会因退出门户即时断开；退出后新请求/重连会被拒绝。使用完研究页面应关闭标签页。

回滚：移除量化路由并恢复门户之前镜像；停止量化容器，不删除命名卷。

2026-11-23 已完成生产浏览器验证：登录后返回量化页面、WebSocket、实际回测、报告ZIP下载（13个文件）、CSV上传、DCF计算和首页入口。测试脚本为 `tests/quant.mjs`，通过环境变量传入测试密码，禁止将密码写入仓库。
