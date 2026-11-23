import React, { useEffect, useState } from "react";
import { Button, Card, Tag } from "animal-island-ui";
import { DownloadIcon, BookOpenIcon, LeafIcon } from "naive-icons";

export default function IOSInstall() {
  const [installed, setInstalled] = useState(false);
  const [prompt, setPrompt] = useState(null);
  useEffect(() => {
    setInstalled(
      matchMedia("(display-mode: standalone)").matches ||
        !!navigator.standalone,
    );
    const offer = (event) => {
      event.preventDefault();
      setPrompt(event);
    };
    const done = () => {
      setInstalled(true);
      setPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", offer);
    window.addEventListener("appinstalled", done);
    return () => {
      window.removeEventListener("beforeinstallprompt", offer);
      window.removeEventListener("appinstalled", done);
    };
  }, []);
  return (
    <section className="ios-install">
      <Tag color="app-green">栖站 · 随身小岛</Tag>
      <h1>把栖站放到主屏幕</h1>
      <p className="ios-intro">
        熟悉的小岛，随时打开。免费安装，无需签名，也不用每隔几天续签。
      </p>
      {installed && <p role="status">你正在使用主屏幕版栖站。</p>}
      <div className="ios-options">
        <Card pattern="app-green">
          <DownloadIcon size={36} />
          <h2>在 iPhone 上安装</h2>
          <ol>
            <li>用 Safari 打开 sg.996cjz.com。</li>
            <li>点“分享”，选择“添加到主屏幕”。</li>
            <li>如有“作为网页 App 打开”选项，请开启，再点“添加”。</li>
          </ol>
          <p>
            以后从主屏幕的小岛图标进入。无需下载 IPA，也无需 Apple 开发者账号。
          </p>
          <Button type="primary" onClick={() => location.assign("/")}>
            打开栖站首页
          </Button>
        </Card>
        <Card pattern="app-yellow">
          <BookOpenIcon size={36} />
          <h2>把学习笔记变成随身听</h2>
          <p>
            在 Obsidian
            笔记中选择章节，生成讲解和音频。代码讲思路，公式讲含义，生成后点播放即可收听。
          </p>
          <ul>
            <li>完整音频播放、倍速和进度记忆</li>
            <li>支持锁屏播放控制；系统可能因资源或省电策略中断</li>
            <li>需要网络；首次生成使用你的 AI 额度</li>
          </ul>
          <Button onClick={() => location.assign("/notes/")}>去听笔记</Button>
          <p className="muted">
            开始播放后可以锁屏。请保留这个页面，关闭页面或强制退出 App
            会停止播放。
          </p>
        </Card>
      </div>
      <div className="ios-note">
        <LeafIcon size={23} />
        <div>
          <p>
            Android 和桌面浏览器也可以使用浏览器菜单中的“安装应用”。
            {prompt && (
              <Button
                onClick={async () => {
                  await prompt.prompt();
                  setPrompt(null);
                }}
              >
                安装栖站
              </Button>
            )}
          </p>
          <p>
            笔记和音频需要登录后访问，不会被离线缓存。更新在下次打开时生效，不会自动刷新正在播放的页面。
          </p>
          <p>
            <a
              href="https://github.com/motoneko/qizhan-ios"
              target="_blank"
              rel="noreferrer noopener"
            >
              iOS 原生原型
            </a>
            保留，目前暂停分发。
          </p>
        </div>
      </div>
    </section>
  );
}
