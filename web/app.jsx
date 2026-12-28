import { readAPIResponse } from "./api-response";
import Translator from "./translator.jsx";
const Security = React.lazy(() => import("./security.jsx"));
import QuotaReset from "./quota-reset";
import Bandwidth from "./bandwidth";
const VPN = React.lazy(() => import("./vpn.jsx"));
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Button,
  Card,
  Title,
  Input,
  Select,
  Background,
  Tag,
  Progress,
  Avatar,
  Divider,
  Footer,
  Time,
  CodeBlock,
  Modal,
} from "animal-island-ui";
import {
  HomeIcon,
  LeafIcon,
  TreeIcon,
  FlowerIcon,
  SunIcon,
  CloudIcon,
  ChatIcon,
  WrenchIcon,
  BookOpenIcon,
  ActivityIcon,
  WalletIcon,
  ArrowRightIcon,
  PlusIcon,
  TrashIcon,
  SendIcon,
  CopyIcon,
  DownloadIcon,
  RefreshIcon,
  LockIcon,
  CompassIcon,
  BookmarkIcon,
  SettingsIcon,
  SailboatIcon,
} from "naive-icons";
import "animal-island-ui/style";
import "./style.css";
import QRCode from "qrcode";
import { diffLines } from "diff";
const Claude = React.lazy(() => import("./claude.jsx"));
const Books = React.lazy(() => import("./books.jsx"));
const Ashuai = React.lazy(() => import("./ashuai.jsx"));
const FMHY = React.lazy(() => import("./fmhy.jsx"));
const Notes = React.lazy(() => import("./notes.jsx"));
const ChatMarkdown = React.lazy(() => import("./chat-markdown.jsx"));
import IOSInstall from "./ios.jsx";
import ThemePicker from "./theme-picker.jsx";

const modules = [
  {
    id: "rooms",
    title: "协作房间",
    short: "开发协作岛",
    desc: "让 agy 主持、Codex 开发与独立审查，重要分歧由你决定。",
    hint: "Issue 开发 · PR 审查 · 群聊决策",
    color: "app-teal",
    Icon: ChatIcon,
  },
  {
    id: "claude",
    title: "Claude 遥控台",
    short: "云端工作室",
    desc: "在小岛服务器上运行 Claude，继续项目与对话。",
    hint: "VPS 执行 · 官方登录",
    color: "app-orange",
    Icon: SettingsIcon,
  },
  {
    id: "books",
    title: "栖站书架",
    short: "私人藏书室",
    desc: "收藏电子书、古诗文和阿衰漫画，接着上次那一页看。",
    hint: "导入 · 分类 · 续读",
    color: "app-yellow",
    Icon: BookOpenIcon,
  },
  {
    id: "fmhy",
    title: "FMHY 资源库",
    short: "岛屿发现馆",
    desc: "从社区精选目录中，发现好用的工具与资源。",
    hint: "分类浏览 · 搜索 · 收藏",
    color: "app-green",
    Icon: CompassIcon,
  },
  {
    id: "translate",
    title: "AI 翻译",
    short: "语言小屋",
    desc: "自动识别语言，让表达跨越语言边界。",
    hint: "自动识别 · 指定目标语言",
    color: "app-green",
    Icon: BookOpenIcon,
  },
  {
    id: "quant",
    title: "量化工作台",
    short: "量化研究室",
    desc: "行情、回测与估值研究。",
    hint: "研究与实验",
    color: "app-blue",
    Icon: ActivityIcon,
  },
  {
    id: "notes",
    title: "Obsidian 笔记",
    short: "岛屿图书馆",
    desc: "翻开自己的知识库，让积累的想法再次相遇。",
    hint: "目录浏览 · 全文搜索 · 只读",
    color: "app-green",
    Icon: BookOpenIcon,
  },
  {
    id: "draw",
    title: "协作白板",
    short: "创作白板",
    desc: "把想法分成项目，邀请朋友一起画。",
    hint: "多项目 · 实时协作 · 分享",
    color: "app-yellow",
    Icon: CompassIcon,
  },
  {
    id: "chat",
    title: "AI 聊天工作台",
    short: "聊天树屋",
    desc: "带上一个问题，和 AI 聊聊新的可能。",
    hint: "多模型对话 · 历史记录",
    color: "app-teal",
    Icon: ChatIcon,
  },
  {
    id: "agy",
    title: "agy 遥控台",
    short: "Antigravity 工作室",
    desc: "连接本机 agy，查看会话、发送任务与处理审批。",
    hint: "本机执行 · 远程协作",
    color: "app-teal",
    Icon: SettingsIcon,
  },
  {
    id: "codex",
    title: "Codex 遥控台",
    short: "随身工作室",
    desc: "连接电脑上的 Codex，会话、进度与审批随时掌握。",
    hint: "本机执行 · 远程协作",
    color: "app-teal",
    Icon: SettingsIcon,
  },
  {
    id: "tools",
    title: "个人工具箱",
    short: "万能工具铺",
    desc: "那些繁琐的小事，交给顺手的小工具。",
    hint: "本地处理 · 即开即用",
    color: "app-yellow",
    Icon: WrenchIcon,
  },
  {
    id: "security",
    title: "访问与安全",
    short: "小岛安全观察站",
    desc: "访问来源、登录失败与安全事件，一眼看清。",
    hint: "全球来源 · 记录查询",
    color: "app-teal",
    Icon: SettingsIcon,
  },
  {
    id: "status",
    title: "服务状态页",
    short: "岛屿观测站",
    desc: "看看小岛的脉搏，一切是否运转如常。",
    hint: "服务健康 · 主机资源",
    color: "app-blue",
    Icon: ActivityIcon,
  },
  {
    id: "quota",
    title: "额度看板",
    short: "能量补给站",
    desc: "出发前，看看你的 AI 能量还剩多少。",
    hint: "账号额度 · 重置时间",
    color: "app-orange",
    Icon: WalletIcon,
  },
];
modules.sort((a, b) => {
  const order = [
    "rooms",
    "agy",
    "codex",
    "claude",
    "translate",
    "notes",
    "draw",
    "chat",
    "quant",
    "fmhy",
    "books",
    "tools",
    "security",
    "status",
    "quota",
  ];
  return order.indexOf(a.id) - order.indexOf(b.id);
});
const pageID = location.pathname.split("/")[1] || "home";
const bookRoute = pageID === "books" || pageID === "ashuai";
if (bookRoute) document.documentElement.classList.add("shelf-session");
const here = modules.find((m) => m.id === (pageID === "ashuai" ? "books" : pageID));
let inform = () => {};
async function api(route, options = {}) {
  const opts = { credentials: "same-origin", ...options };
  if (opts.body) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = JSON.stringify(opts.body);
  }
  opts.headers = { ...opts.headers, Accept: "application/json" };
  const r = await fetch("/portal-api/" + route, opts);
  return readAPIResponse(r, () => {
    if (route !== "login")
      window.dispatchEvent(new Event("portal-session-expired"));
  });
}
const list = (kind) => api("records?kind=" + kind);
const save = (kind, title, body, id = "") =>
  api("records", {
    method: "POST",
    body: { kind, title, body: JSON.stringify(body), id },
  });
const go = (path) => {
  location.href = path;
};
const copy = (text) =>
  navigator.clipboard
    .writeText(text)
    .then(() => inform("已放进剪贴板"))
    .catch(() => inform("复制失败，请手动选择文本"));
function download(url, name) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
}
function downloadText(content, name) {
  const u = URL.createObjectURL(
    new Blob([content], {
      type: name.endsWith(".html") ? "text/html" : "text/plain",
    }),
  );
  download(u, name);
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}
const bytes = (n) => (Number(n) / 1024 / 1024 / 1024).toFixed(1) + " GB";
const date = (s) => {
  if (!s) return "暂无记录";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "暂无记录" : d.toLocaleString("zh-CN");
};
function Label({ children, htmlFor }) {
  return <label htmlFor={htmlFor}>{children}</label>;
}
function PageHeader({ children, action }) {
  return (
    <div className="page-heading">
      <div>
        <Tag color={here?.color || "app-teal"} size="small">
          {here?.short || "欢迎登岛"}
        </Tag>
        <h1>{here?.title || "个人空间"}</h1>
        <p>{children || here?.desc}</p>
      </div>
      {action}
    </div>
  );
}
function Message({ children }) {
  return (
    <div className="notice" role="status">
      <LeafIcon size={22} />
      <span>{children}</span>
    </div>
  );
}
function Blank({ children, Icon = LeafIcon }) {
  return (
    <div className="empty">
      <Icon size={55} />
      <p>{children}</p>
    </div>
  );
}
function Confirm({ record, onClose, onDone }) {
  return (
    <Modal
      variant="game"
      open={!!record}
      title="要收起这段回忆吗？"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>再想想</Button>
          <Button
            type="primary"
            danger
            onClick={async () => {
              try {
                await api("records", {
                  method: "DELETE",
                  body: { id: record.id },
                });
                onDone();
                onClose();
                inform("已删除");
              } catch (e) {
                inform(e.message);
              }
            }}
          >
            确定删除
          </Button>
        </>
      }
    >
      <p>删除后无法恢复这条记录。</p>
    </Modal>
  );
}
function App() {
  const [session, setSession] = useState(null),
    [startupFailed, setStartupFailed] = useState(false),
    [startupAttempt, setStartupAttempt] = useState(0),
    [toast, setToast] = useState("");
  useEffect(() => {
    inform = setToast;
    const controller = new AbortController();
    // Give cold mobile connections time for the authenticated first load.
    // Background checks and resume protection remain in session-guard.
    const timer = setTimeout(() => controller.abort(), bookRoute ? 25000 : 8000);
    setStartupFailed(false);
    api("session", { signal: controller.signal, priority: "high" })
      .then((s) => {
        if (!s.authenticated) location.replace("/");
        else setSession(s);
      })
      .catch(() => setStartupFailed(true))
      .finally(() => clearTimeout(timer));
    if (bookRoute) {
      const route = pageID === "books" ? import("./books.jsx") : import("./ashuai.jsx");
      route.catch(() => {});
    }
    const expire = () => {
      document.documentElement.style.visibility = "hidden";
      setSession({ authenticated: false });
      document.title = "栖站";
      location.replace("/");
    };
    window.addEventListener("portal-session-expired", expire);
    return () => {
      clearTimeout(timer);
      controller.abort();
      window.removeEventListener("portal-session-expired", expire);
    };
  }, [startupAttempt]);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(""), 4000);
      return () => clearTimeout(t);
    }
  }, [toast]);
  if (!session)
    return (
      <Background className="loading-island">
        <Card className="island-arrival-card">
          <span className="island-arrival-badge">
            <LeafIcon size={34} />
          </span>
          <h1>栖站</h1>
          <p className="muted" role="status">
            {startupFailed
              ? "连接暂时不可用，请检查网络后重试。"
              : "正在驶向你的小岛…"}
          </p>
          {startupFailed && (
            <Button
              type="primary"
              onClick={() => setStartupAttempt((n) => n + 1)}
            >
              重试
            </Button>
          )}
        </Card>
      </Background>
    );
  if (!session.authenticated) return null;
  return (
    <Background type="default" className="island-background">
      <div className={"island-shell page-" + pageID}>
        <header className="island-header">
          <a href="/" className="brand">
            <span className="brand-leaf">
              <LeafIcon size={37} />
            </span>
            <span>
              <strong>栖站</strong>
              <small>MY LITTLE AI ISLAND</small>
            </span>
          </a>
          <nav className="desktop-shortcuts">
            <a href="/" aria-current={pageID === "home" ? "page" : undefined}>
              岛屿首页
            </a>
            <a href="/chat/">开始聊天</a>
            <a href="/notes/">翻翻笔记</a>
          </nav>
          <div className="header-actions">
            <ThemePicker />
            <Tag color="app-green" size="small">
              {session.authenticated ? "岛民已归来" : "欢迎来做客"}
            </Tag>
            <Button
              id="account"
              size="small"
              icon={
                session.authenticated ? (
                  <HomeIcon size={18} />
                ) : (
                  <LockIcon size={18} />
                )
              }
              onClick={async () => {
                if (session.authenticated) {
                  await api("logout", {
                    method: "POST",
                    body: {},
                    keepalive: true,
                  });
                  try {
                    localStorage.setItem(
                      "portal-auth-changed",
                      String(Date.now()),
                    );
                  } catch {}
                  setSession({ authenticated: false });
                  document.title = "栖站";
                  location.replace("/");
                } else go("/portal-login/");
              }}
            >
              {session.authenticated ? "退出登录" : "登录小岛"}
            </Button>
          </div>
        </header>
        {pageID !== "home" && (
          <nav className="module-nav" aria-label="功能导航">
            <Button
              size="small"
              type="text"
              icon={<HomeIcon size={19} />}
              onClick={() => go("/")}
            >
              首页
            </Button>
            {modules.map((m) => (
              <Button
                key={m.id}
                size="small"
                type={here?.id === m.id ? "primary" : "text"}
                icon={<m.Icon size={19} />}
                onClick={() => go("/" + m.id + "/")}
              >
                {m.title}
              </Button>
            ))}
          </nav>
        )}
        <main>
          <ModuleBoundary>
            <React.Suspense
              fallback={
                <Card className="module-loading">
                  <LeafIcon size={26} />
                  <p role="status">正在准备页面…</p>
                </Card>
              }
            >
              {pageID === "home" ? (
                <Home session={session} />
              ) : pageID === "ios" ? (
                <IOSInstall />
              ) : pageID === "draw" ? (
                <DrawingWorkspace />
              ) : pageID === "tools" ? (
                <Tools />
              ) : pageID === "chat" ? (
                <Chat session={session} />
              ) : pageID === "translate" ? (
                <Translator api={api} />
              ) : pageID === "claude" ? (
                <Claude api={api} />
              ) : pageID === "books" ? (
                <Books api={api} />
              ) : pageID === "ashuai" ? (
                <Ashuai api={api} />
              ) : pageID === "fmhy" ? (
                <FMHY api={api} />
              ) : pageID === "notes" ? (
                <Notes api={api} />
              ) : pageID === "security" ? (
                <Security api={api} />
              ) : pageID === "status" ? (
                <Status />
              ) : pageID === "quota" ? (
                <Quota />
              ) : (
                <Home session={session} />
              )}
            </React.Suspense>
          </ModuleBoundary>
        </main>
        <Divider type="ocean-wave" />
        <div className="footer-links">
          <a href="/ios/">
            <DownloadIcon size={17} /> 安装到手机
          </a>
          <a href="/admin/dashboard">
            <SettingsIcon size={17} /> Sub2API 管理后台
          </a>
          <a href="/dashboard">
            <HomeIcon size={17} /> Sub2API 用户中心
          </a>
          <a
            href="https://github.com/motoneko/personal-ai-portal"
            target="_blank"
            rel="noreferrer"
          >
            开源仓库
          </a>
        </div>
        <Footer text="栖站 · 留一点时间，做喜欢的事。" />
      </div>
      {toast && (
        <div className="toast" role="status">
          <Card pattern="app-yellow">
            <FlowerIcon size={24} />
            {toast}
          </Card>
        </div>
      )}
    </Background>
  );
}
function Island() {
  return (
    <div className="island-scene" aria-hidden="true">
      <div className="scene-sun">
        <SunIcon size={66} />
      </div>
      <div className="scene-cloud cloud-one">
        <CloudIcon size={80} />
      </div>
      <div className="scene-cloud cloud-two">
        <CloudIcon size={55} />
      </div>
      <div className="island-sea"></div>
      <div className="island-land"></div>
      <div className="scene-tree">
        <TreeIcon size={130} />
      </div>
      <div className="scene-home">
        <HomeIcon size={116} />
      </div>
      <div className="scene-flower">
        <FlowerIcon size={42} />
      </div>
      <div className="scene-flower second">
        <FlowerIcon size={31} />
      </div>
      <div className="scene-boat">
        <SailboatIcon size={58} />
      </div>
      <div className="scene-label">
        <Tag color="app-teal" variant="solid">
          <LeafIcon size={16} /> YOUR HAPPY PLACE
        </Tag>
      </div>
    </div>
  );
}

function Home({ session }) {
  const [recent, setRecent] = useState([]);
  useEffect(() => {
    if (!session.authenticated) return;
    Promise.all(
      ["chat", "drawing"].map((kind) =>
        api("records?kind=" + kind + "&summary=1"),
      ),
    )
      .then((groups) =>
        setRecent(
          groups
            .flat()
            .sort((a, b) => b.updated - a.updated)
            .slice(0, 4),
        ),
      )
      .catch(() => {});
  }, [session.authenticated]);
  const primary = ["rooms", "agy", "codex", "translate", "notes"];
  return (
    <div className="home-content">
      <section className="welcome">
        <div className="welcome-copy">
          <Title color="app-yellow" size="small" variant="ribbon">
            你的小岛，你的节奏
          </Title>
          <h1>
            留一点时间，
            <br />
            做点<span>喜欢的事。</span>
          </h1>
          <p>
            画下想法，读读笔记，做一次小小的研究。
            <br />
            熟悉的工具，都在这座小岛上。
          </p>
          <div className="hero-buttons">
            <Button
              type="primary"
              icon={<CompassIcon size={22} />}
              onClick={() =>
                document
                  .getElementById("explore")
                  .scrollIntoView({ behavior: "smooth" })
              }
            >
              逛逛小岛
            </Button>
            <Button
              type="text"
              icon={<ChatIcon size={21} />}
              onClick={() => go("/chat/")}
            >
              找 AI 聊聊
            </Button>
          </div>
        </div>
        <Island />
      </section>
      <section id="explore" aria-label="常用功能">
        <div className="section-heading">
          <div>
            <span className="eyebrow">YOUR ISLAND SPACES</span>
            <h2>岛上的好去处</h2>
          </div>
          <span className="muted">创作、研究，也留一处安静阅读</span>
        </div>
        <div className="cards">
          {primary
            .map((id) => modules.find((m) => m.id === id))
            .map((m) => (
              <a className="destination" key={m.id} href={"/" + m.id + "/"}>
                <Card pattern={m.color} hoverable className="destination-card">
                  <div className="destination-top">
                    <m.Icon size={40} />
                    <span className="destination-caption">{m.short}</span>
                  </div>
                  <h3>{m.title}</h3>
                  <p>{m.desc}</p>
                  <span className="muted">{m.hint}</span>
                </Card>
              </a>
            ))}
        </div>
      </section>
      {recent.length > 0 && (
        <section className="home-recent">
          <div className="section-heading">
            <h2>最近的内容</h2>
            <span className="muted">继续上次的想法</span>
          </div>
          {recent.length ? (
            <div className="recent-grid">
              {recent.map((r) => (
                <a
                  key={r.id}
                  href={
                    r.kind === "drawing"
                      ? "/draw/?legacy=1"
                      : "/" + r.kind + "/?record=" + encodeURIComponent(r.id)
                  }
                >
                  <Card hoverable>
                    <strong>{r.title}</strong>
                    <span>
                      {
                        modules.find(
                          (m) =>
                            m.id === (r.kind === "drawing" ? "draw" : r.kind),
                        )?.title
                      }{" "}
                      · {new Date(r.updated * 1000).toLocaleDateString("zh-CN")}
                    </span>
                  </Card>
                </a>
              ))}
            </div>
          ) : (
            <Card type="dashed">
              <p className="recent-empty">
                {session.authenticated
                  ? "从一段对话或一张白板开始，保存的内容会出现在这里。"
                  : "登录后，在这里继续你的对话和白板。"}
              </p>
            </Card>
          )}
        </section>
      )}
      <nav className="home-utilities" aria-label="其他入口">
        {modules
          .filter((m) => !primary.includes(m.id))
          .map((m) => (
            <a key={m.id} href={"/" + m.id + "/"}>
              <m.Icon size={22} />
              {m.title}
            </a>
          ))}
      </nav>
    </div>
  );
}
function ModelPicker({ session, value, onChange, disabled }) {
  const [models, setModels] = useState([session.model]);
  useEffect(() => {
    api("models")
      .then((d) =>
        setModels([
          ...new Set([session.model, ...(d.data || []).map((x) => x.id)]),
        ]),
      )
      .catch((e) => inform(e.message));
  }, [session.model]);
  return (
    <div className="model-picker" id="model">
      <Label>选择你的 AI 伙伴</Label>
      <Select
        aria-label="选择模型"
        value={value}
        onChange={onChange}
        options={models.map((id) => ({ key: id, label: id }))}
        showSearch
        disabled={disabled}
      />
    </div>
  );
}
function useRecords(kind) {
  const [items, setItems] = useState([]);
  const refresh = () =>
    list(kind)
      .then(setItems)
      .catch((e) => inform(e.message));
  useEffect(() => {
    refresh();
  }, [kind]);
  return [items, refresh];
}
function History({ items, onSelect, active, kind }) {
  return (
    <div className="history-list">
      {items.length ? (
        items.map((r) => (
          <Button
            key={r.id}
            className="history-item"
            size="small"
            type={active === r.id ? "primary" : "text"}
            data-chat={kind === "chat" ? r.id : undefined}
            data-record={kind !== "chat" ? r.id : undefined}
            onClick={() => onSelect(r)}
            icon={<BookmarkIcon size={17} />}
          >
            {r.title || "未命名记录"}
          </Button>
        ))
      ) : (
        <p className="muted">
          回忆还在路上，
          <br />
          从第一次探索开始吧。
        </p>
      )}
    </div>
  );
}
function Chat({ session }) {
  const [items, refresh] = useRecords("chat"),
    [prompts, refreshPrompts] = useRecords("prompt"),
    [chat, setChat] = useState({ id: "", messages: [] }),
    [text, setText] = useState(""),
    [model, setModel] = useState(session.model),
    [busy, setBusy] = useState(false),
    [deleting, setDeleting] = useState(null);
  const openedRecord = useRef(false);
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("record");
    const r = items.find((r) => r.id === id);
    if (r && !openedRecord.current) {
      openedRecord.current = true;
      setChat({ ...JSON.parse(r.body), id: r.id });
    }
  }, [items]);
  const messagesRef = useRef();
  useEffect(() => {
    messagesRef.current?.scrollTo(0, messagesRef.current.scrollHeight);
  }, [chat.messages, busy]);
  async function send(e) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    const prompt = text.trim(),
      history = chat.messages;
    setText("");
    setBusy(true);
    setChat({
      ...chat,
      messages: [...history, { role: "user", content: prompt }],
    });
    try {
      const d = await api("generate", {
        method: "POST",
        body: { model, mode: "chat", prompt, history },
      });
      const next = {
        ...chat,
        messages: [
          ...history,
          { role: "user", content: prompt },
          { role: "assistant", content: d.text },
        ],
      };
      setChat(next);
      try {
        const r = await save(
          "chat",
          next.messages[0].content.slice(0, 40),
          next,
          chat.id,
        );
        setChat({ ...next, id: r.id });
        refresh();
      } catch (e) {
        inform("回复已生成，但保存失败：" + e.message);
      }
    } catch (e) {
      setChat({ ...chat, messages: history });
      setText(prompt);
      inform(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        action={
          <Button
            icon={<PlusIcon size={20} />}
            disabled={busy}
            id="new-chat"
            onClick={() => {
              setChat({ id: "", messages: [] });
              setText("");
            }}
          >
            新对话
          </Button>
        }
      />
      {!session.aiConfigured && <Message>请先在服务器配置模型密钥。</Message>}
      <div className="workspace">
        <Card className="history">
          <Title size="small" color="app-yellow" variant="tab">
            我的聊天手帐
          </Title>
          <History
            items={items}
            onSelect={(r) => {
              if (!busy) setChat({ ...JSON.parse(r.body), id: r.id });
            }}
            active={chat.id}
            kind="chat"
          />
          <Divider type="hairline" />
          <h3>口袋提示词</h3>
          {prompts.map((r) => (
            <div className="prompt-row" key={r.id}>
              <Button
                type="text"
                size="small"
                data-prompt={r.id}
                onClick={() => setText(JSON.parse(r.body).text)}
              >
                {r.title}
              </Button>
              <Button
                type="text"
                size="small"
                danger
                aria-label="删除提示词"
                onClick={() => setDeleting({ ...r, isPrompt: true })}
                icon={<TrashIcon size={16} />}
              />
            </div>
          ))}
          <Button
            id="save-prompt"
            size="small"
            type="dashed"
            icon={<BookmarkIcon size={18} />}
            onClick={async () => {
              if (!text.trim()) return inform("先写下想收藏的提示词");
              try {
                await save("prompt", text.slice(0, 40), { text });
                refreshPrompts();
                inform("提示词已收藏");
              } catch (e) {
                inform(e.message);
              }
            }}
          >
            收藏当前提示词
          </Button>
        </Card>
        <Card className="chat-room">
          <div className="row spread">
            <ModelPicker
              session={session}
              value={model}
              onChange={setModel}
              disabled={busy}
            />
            <Button
              id="delete-chat"
              size="small"
              type="text"
              danger
              disabled={!chat.id || busy}
              icon={<TrashIcon size={19} />}
              onClick={() => setDeleting(chat)}
            >
              删除对话
            </Button>
          </div>
          <div id="messages" className="messages" ref={messagesRef}>
            {!chat.messages.length ? (
              <Blank Icon={ChatIcon}>
                坐下来，聊聊今天的想法。
                <br />
                一个好问题，就是一次好探索。
              </Blank>
            ) : (
              chat.messages.map((m, i) => (
                <div key={i} className={"bubble " + m.role}>
                  <Avatar
                    size={30}
                    icon={m.role === "user" ? <HomeIcon /> : <LeafIcon />}
                  />
                  <div>
                    <small>{m.role === "user" ? "岛主" : "AI 伙伴"}</small>
                    {m.role === "assistant" ? (
                      <React.Suspense
                        fallback={
                          <div style={{ whiteSpace: "pre-wrap" }}>
                            {m.content}
                          </div>
                        }
                      >
                        <ChatMarkdown content={m.content} />
                      </React.Suspense>
                    ) : (
                      <div>{m.content}</div>
                    )}
                  </div>
                </div>
              ))
            )}
            {busy && <Message>AI 正在整理思绪，请稍等一会儿…</Message>}
          </div>
          <form id="chat-form" onSubmit={send}>
            <Label htmlFor="chat-input">想说点什么？</Label>
            <textarea
              id="chat-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  e.currentTarget.form.requestSubmit();
                }
              }}
              placeholder="把问题、想法或一声问候留在这里…"
              required
            />
            <div className="row spread">
              <small className="muted">
                回复后自动保存 · Shift + Enter 换行
              </small>
              <Button
                htmlType="submit"
                id="send"
                type="primary"
                loading={busy}
                icon={<SendIcon size={21} />}
              >
                发送消息
              </Button>
            </div>
          </form>
        </Card>
      </div>
      <Confirm
        record={deleting}
        onClose={() => setDeleting(null)}
        onDone={() => {
          if (deleting?.isPrompt) refreshPrompts();
          else {
            setChat({ id: "", messages: [] });
            refresh();
          }
        }}
      />
    </>
  );
}
function Tools() {
  const [json, setJSON] = useState(""),
    [jsonOut, setJSONOut] = useState(""),
    [stamp, setStamp] = useState(""),
    [stampOut, setStampOut] = useState(""),
    [a, setA] = useState(""),
    [b, setB] = useState(""),
    [diff, setDiff] = useState([]),
    [qr, setQR] = useState(""),
    [hasQR, setHasQR] = useState(false);
  const canvas = useRef();
  function format(min) {
    try {
      setJSONOut(JSON.stringify(JSON.parse(json), null, min ? 0 : 2));
    } catch (e) {
      setJSONOut("JSON 语法错误：" + e.message);
    }
  }
  function convert(value = stamp) {
    const s = value.trim();
    const d = /^\d+$/.test(s)
      ? new Date(Number(s) * (s.length <= 10 ? 1000 : 1))
      : new Date(s);
    setStampOut(
      Number.isNaN(d.getTime())
        ? "无法识别该日期，请使用 ISO 日期或 Unix 时间戳。"
        : `本地时间：${d.toLocaleString()}\nUTC：${d.toISOString()}\n秒：${Math.floor(d.getTime() / 1000)}\n毫秒：${d.getTime()}`,
    );
  }
  return (
    <>
      <PageHeader />
      <Message>在你的浏览器里悄悄完成。输入内容不会上传到服务器。</Message>
      <div className="tool-grid">
        <Card className="tool-card">
          <Title size="small" color="app-teal" variant="tab">
            JSON 整理盒
          </Title>
          <Label htmlFor="json-input">放入 JSON 内容</Label>
          <textarea
            id="json-input"
            value={json}
            onChange={(e) => setJSON(e.target.value)}
            placeholder='{"hello": "island"}'
          />
          <div className="row">
            <Button
              id="json-format"
              type="primary"
              onClick={() => format(false)}
            >
              格式化
            </Button>
            <Button id="json-min" onClick={() => format(true)}>
              压缩
            </Button>
            <Button
              id="json-copy"
              icon={<CopyIcon size={18} />}
              onClick={() => copy(jsonOut)}
            >
              复制
            </Button>
          </div>
          <div id="json-output" className="output">
            {jsonOut || "整齐的结果会出现在这里"}
          </div>
        </Card>
        <Card className="tool-card">
          <Title size="small" color="app-yellow" variant="tab">
            时间转换钟
          </Title>
          <Label htmlFor="timestamp">Unix 时间戳或日期</Label>
          <Input
            id="timestamp"
            value={stamp}
            onChange={(e) => setStamp(e.target.value)}
            placeholder="例如 1794960000 或 ISO 日期"
          />
          <div className="row">
            <Button id="time-convert" type="primary" onClick={() => convert()}>
              转换
            </Button>
            <Button
              id="time-now"
              onClick={() => {
                const s = String(Date.now());
                setStamp(s);
                convert(s);
              }}
            >
              此时此刻
            </Button>
          </div>
          <div id="time-output" className="output">
            {stampOut || "支持秒、毫秒、本地时间和 UTC 互转"}
          </div>
          <div className="clock-corner">
            <Time locale="zh-cn" />
          </div>
        </Card>
        <Card className="tool-card">
          <Title size="small" color="app-green" variant="tab">
            文本找不同
          </Title>
          <Label htmlFor="diff-a">原始内容</Label>
          <textarea
            id="diff-a"
            value={a}
            onChange={(e) => setA(e.target.value)}
            placeholder="原来的文字…"
          />
          <Label htmlFor="diff-b">修改后内容</Label>
          <textarea
            id="diff-b"
            value={b}
            onChange={(e) => setB(e.target.value)}
            placeholder="修改后的文字…"
          />
          <Button
            id="diff-run"
            type="primary"
            onClick={() => {
              if (a.length + b.length > 100000)
                return inform("文本总长度请控制在 10 万字符以内");
              const d = diffLines(a, b, { timeout: 1000 });
              if (!d) return inform("差异太复杂，请缩短文本");
              setDiff(d);
            }}
          >
            找找变化
          </Button>
          <div id="diff-output" className="output">
            {diff.length
              ? diff.map((p, i) => (
                  <span
                    key={i}
                    className={
                      p.added ? "diff-add" : p.removed ? "diff-remove" : ""
                    }
                  >
                    {p.value}
                  </span>
                ))
              : "绿色为新增，红色为删除"}
          </div>
        </Card>
        <Card className="tool-card">
          <Title size="small" color="app-pink" variant="tab">
            二维码邮局
          </Title>
          <Label htmlFor="qr-input">寄送一个网址或一段话</Label>
          <textarea
            id="qr-input"
            value={qr}
            onChange={(e) => setQR(e.target.value)}
            placeholder="想把什么装进二维码？"
          />
          <div className="row">
            <Button
              id="qr-run"
              type="primary"
              onClick={async () => {
                try {
                  await QRCode.toCanvas(canvas.current, qr, {
                    width: 240,
                    margin: 2,
                  });
                  setHasQR(true);
                } catch {
                  inform("请输入有效内容，长文本可能超出容量");
                }
              }}
            >
              生成二维码
            </Button>
            <Button
              id="qr-download"
              icon={<DownloadIcon size={19} />}
              onClick={() =>
                hasQR
                  ? download(canvas.current.toDataURL(), "qrcode.png")
                  : inform("请先生成二维码")
              }
            >
              下载
            </Button>
          </div>
          <canvas id="qr-canvas" ref={canvas} />
          <p className="muted">纯本地生成，让小秘密留在小岛里。</p>
        </Card>
      </div>
    </>
  );
}
function Status() {
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const refresh = useRef(() => {});
  useEffect(() => {
    let closed = false,
      pending = false,
      timer,
      controller;
    async function poll() {
      if (closed || document.hidden || pending) return;
      pending = true;
      setBusy(true);
      controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 10000);
      try {
        const value = await api("status", { signal: controller.signal });
        if (!closed) {
          setData(value);
          setError("");
        }
      } catch (e) {
        if (!closed && !document.hidden)
          setError("状态更新失败，显示的是上次数据；正在重试。");
      } finally {
        clearTimeout(deadline);
        pending = false;
        if (!closed) {
          setBusy(false);
          if (!document.hidden) timer = setTimeout(poll, 30000);
        }
      }
    }
    refresh.current = () => {
      clearTimeout(timer);
      poll();
    };
    const visibility = () => {
      clearTimeout(timer);
      if (document.hidden) controller?.abort();
      else poll();
    };
    poll();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      closed = true;
      clearTimeout(timer);
      controller?.abort();
      refresh.current = () => {};
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  const mem = data?.memory;
  const memoryReady = mem?.MemTotal > 0 && Number.isFinite(mem.MemAvailable);
  const memoryUsage = memoryReady
    ? Math.max(
        0,
        Math.min(100, Math.round((1 - mem.MemAvailable / mem.MemTotal) * 100)),
      )
    : null;
  const seconds = data?.uptimeSeconds;
  const uptime =
    seconds >= 0
      ? `${Math.floor(seconds / 86400)} 天 ${Math.floor(seconds / 3600) % 24} 小时 ${Math.floor(seconds / 60) % 60} 分`
      : "未采集";
  return (
    <>
      <PageHeader
        action={
          <div className="row">
            <Button
              onClick={() => {
                location.hash = "vpn";
                document.getElementById("vpn")?.scrollIntoView();
              }}
            >
              VPN 连接
            </Button>
            <Button
              id="refresh"
              icon={<RefreshIcon size={21} />}
              onClick={() => refresh.current()}
              loading={busy}
            >
              刷新状态
            </Button>
          </div>
        }
      />
      {error && <Message>{error}</Message>}
      <p className="muted status-refresh-note" role="status">
        主机与服务每 30 秒更新 · 带宽每 2 秒更新 · 后台暂停刷新
        {data?.time ? ` · 最近更新：${date(data.time)}` : ""}
      </p>
      {!data ? (
        <Blank Icon={ActivityIcon}>正在聆听小岛的脉搏…</Blank>
      ) : (
        <>
          <div className="stats-grid">
            <Card pattern="app-teal">
              <Tag color="app-teal">内存占用</Tag>
              <h2>{memoryUsage == null ? "未采集" : `${memoryUsage}%`}</h2>
              {memoryReady && (
                <Progress percent={memoryUsage} showInfo={false} />
              )}
              <p>
                {memoryReady
                  ? `${bytes(mem.MemTotal - mem.MemAvailable)} / ${bytes(mem.MemTotal)}`
                  : "等待主机内存指标"}
              </p>
              {mem?.SwapTotal > 0 && (
                <p className="muted">
                  Swap：{bytes(mem.SwapTotal - mem.SwapFree)} /{" "}
                  {bytes(mem.SwapTotal)}
                </p>
              )}
            </Card>
            <Card pattern="app-yellow">
              <Tag color="app-orange">系统负载</Tag>
              <h2>{data.load?.join(" / ") || "未采集"}</h2>
              <p>1 / 5 / 15 分钟平均负载</p>
              <p className="muted">
                {data.cpuCount ? `${data.cpuCount} 个逻辑 CPU · ` : ""}
                负载包含等待任务，不是 CPU 使用率
              </p>
            </Card>
            <Card pattern="app-green">
              <Tag color="app-green">连续运行</Tag>
              <h2 className="status-uptime">{uptime}</h2>
              <p>主机自上次启动起的运行时间</p>
            </Card>
          </div>
          <div className="status-bottom">
            <Card className="service-card">
              <Title size="small" color="app-blue" variant="tab">
                服务健康
              </Title>
              {(data.services || []).map((s) => (
                <div className="status-item" key={s.name}>
                  <span>
                    <ActivityIcon size={23} />
                    {s.name}
                  </span>
                  <Tag
                    color={
                      error ? "app-yellow" : s.ok ? "app-green" : "app-red"
                    }
                  >
                    {error ? "待更新" : s.ok ? "在线" : "异常"} · {s.latencyMs}{" "}
                    ms
                  </Tag>
                </div>
              ))}
              <p className="muted">
                检查已配置服务的内部健康接口；延迟不代表模型生成速度或手机到服务器的延迟。
                <br />
                不验证模型额度、遥控设备在线状态或 Obsidian 同步进度。
              </p>
            </Card>
            {data.disk && (
              <Card className="service-card">
                <Title size="small" color="app-yellow" variant="tab">
                  小岛储物空间
                </Title>
                <h2>
                  {bytes(data.disk.used)}{" "}
                  <small>/ {bytes(data.disk.total)}</small>
                </h2>
                <Progress
                  percent={Math.round((data.disk.used / data.disk.total) * 100)}
                />
                <p>还可存放 {bytes(data.disk.available)}</p>
                <small className="muted">个人站数据卷所在的文件系统</small>
              </Card>
            )}
          </div>
        </>
      )}
      <Bandwidth api={api} />
      <React.Suspense fallback={null}>
        <VPN api={api} />
      </React.Suspense>
    </>
  );
}
function QuotaLine({ label, value, reset }) {
  return (
    <div className="quota-line">
      <div className="row spread">
        <span>{label}</span>
        <strong>
          {value == null ? "未上报" : Number(value).toFixed(1) + "% 剩余"}
        </strong>
      </div>
      {value != null && (
        <Progress
          percent={Math.max(0, Math.min(100, Number(value)))}
          showInfo={false}
        />
      )}
      <small className="muted">
        {reset ? "重置于 " + date(reset) : "暂无重置时间"}
      </small>
    </div>
  );
}
function Quota() {
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [refreshVersion, setRefreshVersion] = useState(0);
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      setData(await api("quota"));
      setRefreshVersion((v) => v + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    refresh();
  }, []);
  return (
    <>
      <PageHeader
        action={
          <Button
            id="refresh"
            icon={<RefreshIcon size={21} />}
            loading={busy}
            onClick={refresh}
          >
            补给情报更新
          </Button>
        }
      />
      {error && <Message>{error}</Message>}
      {!data ? (
        <Blank Icon={WalletIcon}>正在清点你的能量补给…</Blank>
      ) : (
        <>
          <Message>
            共 {data.accounts.length} 个账号，数据来自现有额度服务。最近更新：
            {date(data.generatedAt)}
          </Message>
          <div className="quota-grid">
            {data.accounts.map((a, i) => (
              <Card className="quota-card" key={a.id}>
                <div className="row spread">
                  <Avatar size={48} icon={<WalletIcon size={30} />} />
                  <Tag
                    color={a.status === "active" ? "app-green" : "app-orange"}
                  >
                    {a.platform} · {a.status}
                  </Tag>
                </div>
                <h2>{a.name}</h2>
                <QuotaLine
                  label="5 小时能量"
                  value={a.fiveHourRemaining}
                  reset={a.fiveHourResetAt}
                />
                <QuotaLine
                  label="7 天能量"
                  value={a.sevenDayRemaining}
                  reset={a.sevenDayResetAt}
                />
                <QuotaReset
                  account={a}
                  configured={data.resetConfigured}
                  refreshVersion={refreshVersion}
                  api={api}
                  notify={inform}
                  onUpdated={(patch) =>
                    setData(
                      (current) =>
                        current && {
                          ...current,
                          accounts: current.accounts.map((item) =>
                            item.id === a.id ? { ...item, ...patch } : item,
                          ),
                        },
                    )
                  }
                />
                <Divider type="hairline" />
                <small className="muted">
                  最近同步：{date(a.usageUpdatedAt)}
                </small>
              </Card>
            ))}
          </div>
          {!data.accounts.length && (
            <Blank Icon={WalletIcon}>还没有账号额度数据</Blank>
          )}
        </>
      )}
    </>
  );
}
createRoot(document.getElementById("app")).render(<App />);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () =>
    navigator.serviceWorker.register("/portal-sw.js").catch(() => {}),
  );
}

function DrawingWorkspace() {
  const ref = useRef(null);
  const legacy = new URLSearchParams(location.search).get("legacy") === "1";
  useEffect(() => {
    const listener = (e) => {
      if (
        e.origin !== location.origin ||
        e.source !== ref.current?.contentWindow ||
        e.data?.type !== "qizhan-board-fullscreen"
      )
        return;
      ref.current.classList.toggle(
        "drawing-fullscreen",
        e.data.active === true,
      );
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);
  return (
    <iframe
      ref={ref}
      className="drawing-frame"
      title={legacy ? "Drawnix 白板编辑器" : "协作白板工作区"}
      src={legacy ? "/draw/editor" : "/draw/workspace"}
      allow="fullscreen; clipboard-write"
      allowFullScreen
    />
  );
}

class ModuleBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <Card className="island-arrival-card" role="alert">
        <span className="island-arrival-badge">
          <LeafIcon size={34} />
        </span>
        <h2>稍等一下</h2>
        <p className="muted">页面加载失败，请检查网络后重试。</p>
        <Button type="primary" onClick={() => location.reload()}>
          重新加载
        </Button>
      </Card>
    ) : (
      this.props.children
    );
  }
}
