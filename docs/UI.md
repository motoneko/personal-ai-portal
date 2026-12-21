# Frontend design source

## 网站外观

顶部「外观」提供跟随系统、浅色和深色三种选项，默认跟随系统。iOS Safari/PWA 与桌面浏览器通过 `prefers-color-scheme` 实时切换，返回前台也会重新检查，无需刷新。选择保存在同源的 `portal.appearance.v1`，同步到其他标签页和白板 iframe；存储被禁用时支持本次页面临时切换。

`theme.js` 在页面内容之前设置外观和浏览器主题色，`theme.css` 统一 Animal Island 颜色变量。已安装的 4.0.1 组件仍有硬编码颜色，`build-theme.mjs` 生成只替换颜色的变量兼容层，保留组件形状、尺寸和动画。匿名可用的主题资源没有模块名称或配置；遥控台/量化代理页的额外样式单独鉴权。原笔记纸张/深色阅读偏好保留，默认岛屿阅读主题跟随全站；白板的界面主题为本地偏好，不写入共享画作。

CI 同时在 Chromium 和 WebKit 的 iPhone 模拟环境验证实时系统切换、手动覆盖、刷新与跨页同步、禁止存储回退、登录隐私、公式代码及手机布局。

The frontend uses the actual React components from `animal-island-ui` and icons from `naive-icons`.

Implementation follows the upstream skill:
https://github.com/guokaigdg/animal-island-ui/blob/main/skills/animal-island-ui-style/SKILL.md

References used: `references/react-project.md` and the component prop references for layout, form controls, feedback, decoration, overlays, and data display. Installed package TypeScript declarations take precedence over prose when props differ.

- `Button`, `Card`, `Title`, `Input`, `Select`, `Tag`, `Progress`, `Avatar`, `Background`, `Divider`, `Footer`, `Time`, and `Modal` are library components.
- Styles are imported once with `import 'animal-island-ui/style'`.
- Nunito / Noto Sans SC fonts are bundled locally; no external font service is required.
- Application layout and textarea styling use the library's `--animal-*` tokens.
- Navigation and homepage icons are official `naive-icons` components.
- Confirmation dialogs use `Modal variant="game"`, preserving the organic frame.
- The original UI library and icon licenses are included beside this document.

The frontend bundle is built at image build time. The running service remains a single Go binary; React adds no Node.js process to the server.

## 2026-11 layout revision

The landing page now contains four main destinations (Drawnix, quant research, Obsidian and chat), a recent chat/whiteboard list when populated, and compact utility navigation. The original island illustration is restored without the old status/count panels. Body text is 16px, chat text 17–18px, and secondary text at least 14px. The shared shell is centered at a maximum of 1160px; the drawing canvas alone allows up to 1440px. The chat transcript scrolls within a viewport-sized workspace.

Drawnix runs in an authenticated same-origin frame at `/draw/editor`, inside the Animal Island shell at `/draw/`. Its upstream toolbar/icons retain Drawnix's original interface. The portal's navigation and save button use Animal Island components. Drawnix is MIT licensed; see `Drawnix-LICENSE`. The package is pinned to the upstream published `0.4.0-0` version, not the development branch. Its matching Plait dependencies are pinned to 0.89.2.

Mermaid is kept on the compatible, patched 10.9.8 line: the converter calls APIs removed in Mermaid 11. DOMPurify, KaTeX and UUID transitive versions are overridden to patched versions. Browser integration coverage exercises real drawing, save failures/retry, server persistence, Mermaid/Markdown conversion, `.drawnix` export and mobile layout. `npm audit` reports no known vulnerabilities at this revision.

## 阅读与聊天布局

聊天页单独放宽到 1440px，其余页面保持原有宽度。功能导航中 Obsidian 紧接量化工作台。笔记目录默认只展开 `vllm-learning`，其他目录可手动展开；搜索时自动展开结果目录。

正文可切换专注阅读模式，隐藏外围导航和目录，放大行距与字号；通过固定可见的退出按钮或 Esc 返回。Markdown 围栏代码块展示语言标签、复制按钮和等宽原文，保留缩进，长行仅在代码块内滚动。未知语言仍以原文展示，不执行代码或自动加载外部内容。

## 阅读显示偏好

笔记、聊天、白板、工具箱、状态和额度页统一使用 1440px 最大宽度；首页和登录页保留原有布局。阅读模式旁的显示设置支持正文/代码字号与行距、正文最大宽度、留白、段落间距、字间距、三种字体、暖色/纸张/深色主题，以及代码长行换行。普通笔记视图与阅读模式都实时生效。

设置仅保存在当前浏览器的 `portal.reader.display.v1`，不会写入笔记或服务器。提供恢复默认；损坏或超范围的本地设置会恢复/约束到可用值；浏览器禁止存储时仍可临时调整并显示提示。小屏自动约束内容宽度与留白，防止大屏设置造成横向溢出。

## Markdown 与 Obsidian 阅读格式

默认岛屿主题正文恢复透明背景，沿用页面的暖色；明亮纸张与深色仍可手动选择。

| 格式 | 阅读效果 |
| --- | --- |
| 标题、粗体、斜体、删除线、引用、分隔线、嵌套列表 | 常规 Markdown；保留有序列表起点 |
| GFM 表格 | 列对齐、单元格公式；宽表格独立横向滚动 |
| `$…$`、`$$…$$`、`\(…\)`、`\[…\]` | 本地 KaTeX：上下标、分数、矩阵、aligned 等；代码与转义美元不参与公式解析 |
| 任务列表 | 只读完成/未完成标记，不修改文件 |
| 脚注 | 定义、引用和返回链接 |
| `[[笔记|别名]]`、标题/块引用 | 同目录优先，再使用完整路径或唯一文件名；缺失/同名歧义显示不可点击提示 |
| `[链接](other.md#标题)`、本页锚点 | 笔记跳转与章节定位 |
| `> [!type]`、`[!type]+`、`[!type]-` | 提示块、默认展开/折叠 |
| `==高亮==`、`%%注释%%` | 高亮、隐藏注释（代码内保留原文） |
| YAML frontmatter | 折叠属性原文，不执行 YAML |
| `details/summary`、`sup/sub`、`kbd` | 安全 HTML 子集 |
| Mermaid 围栏 | 笔记中靠近可视区自动绘图，跟随阅读主题，可切换原始大小、查看和复制源码。出错时保留源码。聊天中仍为点击预览 |

范围说明：这是只读 Markdown 浏览器，不是 Obsidian 插件运行环境。Dataview/脚本、自定义插件指令、Canvas、音视频/PDF/图片附件、递归嵌入不执行或加载；图片显示未同步提示，笔记嵌入变为链接。外链只在点击后新窗口打开。Mermaid 标签支持普通换行和强调；自定义初始化、HTML 嵌入资源/远程资源和超过限额的图表保留源码；预览使用清洗后的 SVG 图片，不绑定点击回调。KaTeX 禁止信任命令，限制宏展开/尺寸，无法排版的公式保留原文。

渲染依赖与行为依据：[KaTeX](https://katex.org/docs/options.html)、[Marked 扩展](https://marked.js.org/using_advanced)、[Mermaid](https://mermaid.js.org/config/schema-docs/config.html)。公式和图形资源均本地打包，不向第三方发送笔记内容。`npm run test:markdown` 覆盖表格公式、常见扩展、恶意输入、代码隔离、图表成功/失败回退、深色与移动端布局，并纳入 CI。
