# 主屏幕版与听笔记

用 Safari 打开 https://sg.996cjz.com/ios/，选择“分享 → 添加到主屏幕”（如有“作为网页 App 打开”，开启它）。无 Apple 开发者费用，也不需要每七天重新签名。安装步骤以 [Apple 官方说明](https://support.apple.com/guide/iphone/iphea86e5236/ios) 为准。原生 iOS 原型保留在 https://github.com/motoneko/qizhan-ios ，目前暂停分发。

## 使用

1. 登录栖站，进入 Obsidian 笔记，选择一篇笔记，展开“听笔记”。
2. 选择章节，点击“生成本章讲解与音频”。首次会使用服务器现有的 Sub2API 密钥和默认模型。生成任务在服务器执行，离开页面不会取消。
3. 稍后在“已保存的讲解”中选择结果，点击播放器开始收听。可以查看讲稿、调整速度、拖动进度；支持的浏览器显示锁屏控制。
4. 播放开始后可以尝试锁屏；保留页面，不要强制退出 App。切换笔记/阅读模式不会重建播放器；导航到网站其他页面会中断播放。系统省电、内存回收、来电和网络仍可能中断。真实 iPhone 锁屏行为需要设备验收，桌面模拟测试不能替代。

同一内容、章节、模型和提示词版本复用已生成音频。TTS 失败保留讲稿，重试不重复调用 AI；正文变化会生成新版本。进度仅存在当前浏览器本地。讲稿与音频在服务器保存，最多三十篇、总量一百五十 MiB；达到上限需要手动删除。删除不可恢复。取消任务保留已完成讲稿，后续可重试。

## 讲解边界

按段落/标题分段，保持 fenced code 和独立 display math 连续，不截掉原文。特别长的单块（超过七万字节）明确禁用，请先拆分笔记。AI 提示词要求解释变量、维度、代码过程和小例子，缺失上下文必须注明。每章是讲解而非逐字朗读；可能有遗漏或错误，原文与讲稿可对照核验。不要把生成内容当作已验证结论。

语音使用 MiniMax `speech-2.8-hd` 的播报男声 `Chinese (Mandarin)_Male_Announcer`，以 `auto` 语言模式朗读中英文混合讲稿。常见英文术语、缩写和变量保留原文，不转成中文名称或中文谐音。新缓存版本会重新生成讲稿与音频，已有录音保留。

## 实现与隐私

- 单域名：安装 `/ios/`，受登录保护的任务 `/portal-api/listen`，音频 `/portal-api/listen/audio/{id}`，现有 `/v1` 不变。
- 真实 MP3、HTTP Range、HTML audio、Media Session；支持时设置 Audio Session playback。没有依赖浏览器 speechSynthesis 的后台朗读。
- Service worker 只做联网导航和离线提示，不缓存页面、API、笔记或音频。无自动刷新、无 `skipWaiting`；下一次打开取得新版本。离线不能读笔记/听音频。
- Sub2API 只负责讲稿（`store:false`），语音侧车将讲稿发送到MiniMax 官方语音接口（单独计费），不发送 Sub2API 密钥。服务器读取同步的只读笔记副本；所有写入都在原 portal-data 卷的 `lessons` 子目录与数据库。
- 语音侧车通过独立出网网络调用固定的 MiniMax HTTPS 地址，无宿主端口，不挂笔记、Obsidian 账号或 Sub2API 密钥。不再下载或加载本地语音模型。见 [语音组件来源](../deploy/tts/NOTICE.md)。
- 单生成任务；云端返回的 MP3 经 FFmpeg 解码校验并压缩为 64 kbps MP3。TTS 容器限制 384 MiB RAM、512 MiB RAM+swap、0.5 CPU、64 PID。缓存单文件上限十二 MiB，讲稿最多三千五百字，任务超时二十分钟。取消/断开语音请求终止整个子进程组。重启将未完成任务标为失败，允许手动重试。
- 生成失败不会在客户端或日志输出上游密钥、请求正文、讲稿或同步配置。

## 部署与回滚

继续使用 `docker compose -f compose.yml -f compose.obsidian.yml`。新增镜像 `personal-ai-portal-voice:local`，必须先构建/加载；基础镜像更新时重建以获取依赖安全修复。生产不可仅使用 base compose。`deploy/enable-notes.py` 为现有 Portal HAProxy ACL 添加 `/ios`、`/ios/` 与 `/portal-sw.js`，保留 `/v1` 等路由。

首次发布前备份代码、HAProxy、portal-data，保留原 Portal 镜像。回滚恢复旧代码/镜像/代理后，以两个 compose 文件重启，并单独停止本次新增的 voice 服务，保留所有卷。新增 lessons 表不影响旧程序；不要为了回滚删除用户记录或笔记卷。

CI 验证 Go 权限/CSRF/路径/源版本/缓存/Range/失败重试/取消；浏览器验证真实音频事件、进度/倍速、切笔记和阅读模式、手机布局；语音容器在禁网和生产资源上限下使用模拟 HTTP 响应验证 MiniMax 参数、英文保留、完整音频校验和真实 MP3 编码；CI 不使用付费密钥，真实音色需部署前另行验证。iPhone 真机后台测试单独进行。


## 生成完成邮件通知

开启 `PORTAL_LISTEN_EMAIL_ENABLED=true` 后，新任务的讲稿和完整 MP3 都保存成功时，站点在同一数据库事务中写入待发通知。关闭页面不影响通知；生成失败、取消、读取历史或命中缓存不会发送。升级不会补发旧录音。邮件只包含标题和已登录才能访问的播放链接，不附带笔记正文、音频附件或登录凭据。

复用服务器已有的 `/etc/personal-ai-portal/alerts.env`（SMTP 配置、`ALERT_SITE` 和 `ALERT_TO`）。SMTP 凭据保留在宿主机 root 私密文件，不挂入站点或同步容器。

安装 `deploy/security/notify-lessons.py` 到 `/opt/personal-ai-portal-security/`（同目录保留 `notify.py`），安装 `portal-lesson-mail.service`、`portal-lesson-mail.timer` 到 `/etc/systemd/system/`，执行 `systemctl daemon-reload` 和 `systemctl enable --now portal-lesson-mail.timer`。每分钟处理一封，独立于安全告警的半小时汇总频率。用 `journalctl -u portal-lesson-mail.service` 查看不含正文或凭据的发送结果。

通知队列存于原有 portal-data 数据库；失败指数退避重试，最高间隔一小时，进程退出后租约会恢复。已确认发送的通知不再发送；SMTP 接收成功但确认写入前进程崩溃的极小窗口可能导致重发，重试保留同一 Message-ID。删除讲解后未发送的通知会跳过。邮件链接自动展开对应录音，播放仍需用户点击。

## MiniMax 私密配置

在服务器项目目录创建权限 `600` 的 `.env.voice`（已被 gitignore 和 dockerignore 忽略），仅交给语音侧车：

```dotenv
MINIMAX_API_KEY=你的普通开放平台密钥
```

通过 `python3 deploy/tts/configure.py` 在服务器终端隐藏输入密钥；此命令只保存配置，不重启生产。不要提交密钥、私密讲稿或配置文件到 GitHub。

固定接口 `https://api.minimax.cn/v1/t2a_v2`，模型 `speech-2.8-hd`，音色 `Chinese (Mandarin)_Male_Announcer`。不使用发音替换字典，不将英文字母转成中文谐音。密钥只用于语音侧车的 Authorization，不传到浏览器或 Sub2API。禁止跟随重定向，云端读取超时 900 秒，子进程有整体截止时间，响应/音频均有体积上限。不自动重试，以免重复计费；用户取消不代表供应商退款。

先用公开中英文短句验证，再发布并验证真实章节。需要回滚时，同时恢复旧代码、Portal 镜像、语音镜像和 `.env.voice`，使用两个 compose 文件启动；保留所有数据卷和已有录音。

协议参考：https://platform.minimax.cn/docs/api-reference/speech-t2a-http
