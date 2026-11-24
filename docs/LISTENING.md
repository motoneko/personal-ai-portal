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

语音使用阿里云百炼 `qwen3-tts-flash-realtime` 的阿闻 `Neil`，以 `Auto` 语言模式朗读中英文混合讲稿。常见英文术语、缩写和变量保留原文，不转成中文名称或中文谐音。新缓存版本会重新生成讲稿与音频，已有录音保留。

## 实现与隐私

- 单域名：安装 `/ios/`，受登录保护的任务 `/portal-api/listen`，音频 `/portal-api/listen/audio/{id}`，现有 `/v1` 不变。
- 真实 MP3、HTTP Range、HTML audio、Media Session；支持时设置 Audio Session playback。没有依赖浏览器 speechSynthesis 的后台朗读。
- Service worker 只做联网导航和离线提示，不缓存页面、API、笔记或音频。无自动刷新、无 `skipWaiting`；下一次打开取得新版本。离线不能读笔记/听音频。
- Sub2API 只负责讲稿（`store:false`），语音侧车将讲稿发送到所选地域的阿里云百炼（单独计费），不发送 Sub2API 密钥。服务器读取同步的只读笔记副本；所有写入都在原 portal-data 卷的 `lessons` 子目录与数据库。
- 模型构建时从固定版本下载；运行时语音容器只有私有内部网络，无宿主端口，不挂笔记、账号或 Sub2API 密钥。见 [语音组件来源](../deploy/tts/NOTICE.md)。
- 单生成任务；读音与音频模型在不同子进程依次运行，退出即释放内存。读音分析每段最多三十字符、推理 batch 为一；语音阶段再按完整拼音音节限制为每段二十八音节，防止长句和数字展开使峰值超过内存限制。TTS 容器限制 384 MiB RAM、512 MiB RAM+swap、0.5 CPU、64 PID。缓存单文件上限十二 MiB，讲稿最多三千五百字，任务超时二十分钟。取消/断开语音请求终止整个子进程组。重启将未完成任务标为失败，允许手动重试。
- 生成失败不会在客户端或日志输出上游密钥、请求正文、讲稿或同步配置。

## 部署与回滚

继续使用 `docker compose -f compose.yml -f compose.obsidian.yml`。新增镜像 `personal-ai-portal-voice:local`，必须先构建/加载；基础镜像更新时重建以获取依赖安全修复。生产不可仅使用 base compose。`deploy/enable-notes.py` 为现有 Portal HAProxy ACL 添加 `/ios`、`/ios/` 与 `/portal-sw.js`，保留 `/v1` 等路由。

首次发布前备份代码、HAProxy、portal-data，保留原 Portal 镜像。回滚恢复旧代码/镜像/代理后，以两个 compose 文件重启，并单独停止本次新增的 voice 服务，保留所有卷。新增 lessons 表不影响旧程序；不要为了回滚删除用户记录或笔记卷。

CI 验证 Go 权限/CSRF/路径/源版本/缓存/Range/失败重试/取消；浏览器验证真实音频事件、进度/倍速、切笔记和阅读模式、手机布局；语音容器在禁网和生产资源上限下使用模拟 WebSocket 响应验证 Neil 参数、英文保留和真实 MP3 编码；CI 不使用付费密钥，真实音色需部署前另行验证。iPhone 真机后台测试单独进行。


## Neil 私密配置

在服务器项目目录创建权限 `600` 的 `.env.voice`（已被 gitignore 忽略），仅挂给语音侧车：

```dotenv
DASHSCOPE_API_KEY=你的百炼密钥
DASHSCOPE_REGION=beijing
# 新版业务空间密钥需要填写对应的 workspace ID：
DASHSCOPE_WORKSPACE=ws-yourworkspace
```

地域可选 `beijing` / `singapore`，必须与密钥对应。不要将文件、密钥或私密讲稿提交到 GitHub。通过 `python3 deploy/tts/configure.py` 在服务器终端隐藏输入密钥；此命令只保存配置，不重启生产。

语音侧车有单独出网网络，仍不发布主机端口。端点固定为官方 HTTPS WebSocket 地址，密钥仅作为 Authorization 发送；响应体、密钥和讲稿不写日志。最多一任务，900 秒云端超时、15 分钟 PCM 上限、12 MiB MP3 上限，失败不自动重试以免重复计费。取消会关闭云端连接；已发生的调用仍可能计费。配置就绪后，先用不含私人信息的中英文短句验证声音，再通过两个 compose 文件发布。旧镜像应保留以便回滚。

协议参考：https://help.aliyun.com/en/model-studio/qwen-tts-realtime-client-events
