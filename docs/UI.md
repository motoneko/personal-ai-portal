# Frontend design source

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
