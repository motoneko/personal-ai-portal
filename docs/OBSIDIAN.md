# Obsidian：私人只读笔记空间

`/notes/` 已提供目录浏览、标题/全文搜索和 Markdown 阅读。首页与功能导航均有入口。AI 阅读助手和灵感实验室已下线，旧地址跳转至笔记页，旧数据库记录保留。

**页面可用不代表已连接云端。** 未设置 `PORTAL_NOTES_DIR` 时，页面显示“等待连接笔记库”。账号和库的连接需所有者在私密终端完成；不要将密码、token 或加密口令提交到仓库或聊天。

## 官方同步接入

官方 [Obsidian Headless](https://obsidian.md/help/sync/headless) 支持 Linux 服务器同步 Obsidian Sync；目前为 open beta，需要有效 Sync 订阅。建议独立进程和全新目录，不与桌面客户端共用一个目录。

1. 在受限同步环境安装官方客户端 `obsidian-headless@0.0.14`（Node.js 22+）。为客户端配置和笔记分别提供持久目录。
2. 在私密终端交互执行 `ob login`，然后 `ob sync-list-remote` 确认库名。
3. 在全新笔记目录执行 `ob sync-setup --vault "库名"`。加密口令由交互提示输入，不放在命令参数中。
4. **首次同步前**执行以下设置。排除目录必须由所有者决定；`private` 仅是示例，不要照抄后假定其他目录自动隐藏。

   ```sh
   ob sync-config --mode mirror-remote --configs '' --file-types ''
   ob sync-config --excluded-folders 'private'
   ob sync-config
   ```

5. 确认模式为 `mirror-remote` 后运行 `ob sync`，再启动 `ob sync --continuous`。同步进程需独立限制内存/CPU，Portal 不能取得 Obsidian 登录凭据。
6. 通过独立 Compose override 把该笔记目录只读挂载到 Portal 并启用环境变量。例如（路径须替换为真实同步目录）：

   ```yaml
   services:
     portal:
       environment:
         PORTAL_NOTES_DIR: /notes
       volumes:
         - /srv/obsidian/vault:/notes:ro
   ```

   Portal 运行用户为 UID 10001，须授予目录遍历和文件读取权限，不能授予写入权限。同步凭据目录不得挂载到 Portal。

7. 已有反向代理运行 `sudo python3 deploy/enable-notes.py /etc/haproxy/haproxy.cfg` 增加 `/notes` 路由。它自动备份、验证并重载，不修改 `/v1`。

## 当前支持范围与限制

- 笔记、搜索结果都经过现有会话验证，`Cache-Control: no-store`；退出登录后不可访问。无编辑、上传、删除或回写接口。
- 只读取 UTF-8 `.md` 文件；隐藏目录、隐藏文件和符号链接均不可读取，路径访问限制在配置的库中。`.obsidian` 等配置不会展示。
- Markdown 经 DOMPurify 白名单净化；脚本、iframe、原始表单、图片等嵌入内容禁用。普通相对 `.md` 链接可跳转；外部 HTTP(S) 链接需用户点击。支持公式、双链、脚注、提示块、只读任务列表及自动渲染 Mermaid 图表，详见 [UI 格式说明](UI.md)。图片/PDF 附件未同步，插件脚本不执行。
- 单篇上限 8MiB；目录只读取元数据；每次搜索扫描最多 10,000 项、256MiB 文本、返回最多 2,000 篇。达到上限和跳过文件会在页面说明。较大库应缩小同步范围后使用。同一时间只执行一次目录/全文扫描，避免并行搜索挤占服务器内存。
- “文件更新于”是文件时间，**不是同步成功时间**。“刷新副本”只重新读取服务器文件，不会触发同步。同步异常需检查独立同步进程；此版不声称提供实时同步状态。
- 服务器保存解密后的笔记副本，应与门户数据库一样作为私人数据管理。用户尚未连接账号时不创建示例笔记冒充个人内容。

测试使用隔离目录与人工笔记，覆盖未登录/退出后的拒绝访问、只读方法限制、路径穿越、隐藏文件、符号链接、超大文件、全文搜索、Markdown 脚本净化及手机布局。

## 可选的受限同步容器

仓库提供 `deploy/obsidian/Dockerfile` 和 `compose.obsidian.yml`，固定官方 Headless 版本为 0.0.14。同步容器限制为 192MiB 内存、256MiB 内存加交换空间、0.25 CPU，不开放端口。配置与解密后的笔记使用两个独立卷；Portal 仅能只读访问笔记卷。

先构建并初始化独立卷（以下命令不启动同步）：

```sh
docker compose -f compose.yml -f compose.obsidian.yml build obsidian-sync
docker compose -f compose.yml -f compose.obsidian.yml run --rm --no-deps --entrypoint ob obsidian-sync login
docker compose -f compose.yml -f compose.obsidian.yml run --rm --no-deps --entrypoint ob obsidian-sync sync-list-remote
docker compose -f compose.yml -f compose.obsidian.yml run --rm --no-deps --entrypoint ob obsidian-sync sync-setup --vault '库名' --path /vault
docker compose -f compose.yml -f compose.obsidian.yml run --rm --no-deps --entrypoint ob obsidian-sync sync-config --path /vault --mode mirror-remote --configs '' --file-types '' --excluded-folders ''
```

最后一条的排除目录按自己的需求调整。检查配置后启动：

```sh
docker compose -f compose.yml -f compose.obsidian.yml up -d --no-build
```

入口脚本在每次启动时校验 `mirror-remote`、禁用附件/应用配置同步、完整的库与账号配置；验证失败时不会启动官方同步客户端。日后更新门户也要继续带上两个 Compose 文件，否则会取消笔记挂载。停止同步用 `docker compose -f compose.yml -f compose.obsidian.yml stop obsidian-sync`，不删除卷。

可复用所有者明确授权的桌面账号会话与同一远程库的加密配置，避免重新输入密码。私密迁移必须通过 SSH 标准输入完成，只保存官方 Headless 所需的 token/密钥到服务器私有配置卷，不传输桌面的同步状态数据库，不把凭据放入镜像、环境变量、命令参数或公开仓库。桌面库不受修改。会话失效后需要重新登录；不要调用 logout 去撤销桌面共用的会话。
