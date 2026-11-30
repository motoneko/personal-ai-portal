import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CompassIcon, LeafIcon } from "naive-icons";
import { Button, Input, Modal, Select, Tag } from "animal-island-ui";
import {
  Excalidraw,
  MainMenu,
  CaptureUpdateAction,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import "animal-island-ui/style";
import "@excalidraw/excalidraw/index.css";
import "./board.css";
import { BoardConnection } from "./board-connection";
const base = document.body.dataset.api,
  owner = document.body.dataset.owner === "true";
async function request(path, options = {}) {
  const r = await fetch(`${base}/${path}`, {
    ...options,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  let data;
  try {
    data = await r.json();
  } catch {
    throw Error("服务暂时不可用，请稍后重试。");
  }
  if (!r.ok) {
    const e = Error(data.error || "请求失败");
    e.status = r.status;
    throw e;
  }
  return data;
}
function App() {
  const [session, setSession] = useState(null),
    [projects, setProjects] = useState([]),
    [project, setProject] = useState(null),
    [boards, setBoards] = useState([]),
    [board, setBoard] = useState(null),
    [error, setError] = useState(""),
    [fatal, setFatal] = useState(""),
    [modal, setModal] = useState(null),
    [title, setTitle] = useState(""),
    [busy, setBusy] = useState(false),
    [share, setShare] = useState(null),
    [full, setFull] = useState(false);
  const root = useRef(null),
    dirty = useRef(false);
  const guard = () =>
    !dirty.current ||
    confirm("还有未同步的修改。离开前建议先导出备份，确定离开吗？");
  const expire = useCallback((message) => {
    dirty.current = false;
    exitFull();
    document.documentElement.style.visibility = "";
    setBoard(null);
    setProjects([]);
    setBoards([]);
    setSession(null);
    setShare(null);
    setModal(null);
    setFatal(message);
  }, []);
  async function loadProjects() {
    const data = await request("projects");
    setProjects(data);
    return data;
  }
  async function openProject(p) {
    if (!guard()) return;
    dirty.current = false;
    setBoard(null);
    setProject(p);
    setError("");
    try {
      setBoards(await request(`projects/${p.id}/boards`));
    } catch (e) {
      setError(e.message);
    }
  }
  async function openBoard(b) {
    if (!guard()) return;
    dirty.current = false;
    setBoard(b);
    setError("");
  }
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const s = await request("session");
        if (!live) return;
        setSession(s);
        if (!s.owner && s.scope === "board") {
          const b = await request(`boards/${s.target}`);
          if (live) setBoard(b);
        } else {
          const p = await request("projects");
          if (live) setProjects(p);
          if (!s.owner && p[0]) {
            const rows = await request(`projects/${p[0].id}/boards`);
            if (live) {
              setProject(p[0]);
              setBoards(rows);
            }
          }
        }
      } catch (e) {
        if (live) expire(e.message);
      }
    })();
    const verify = async () => {
      try {
        await request("session");
        document.documentElement.style.visibility = "";
      } catch (e) {
        if (e.status === 401 || e.status === 403) expire(e.message);
      }
    };
    const timer = setInterval(verify, 15000);
    const visible = () => {
      if (!document.hidden) verify();
    };
    const hide = () => {
      document.documentElement.style.visibility = "hidden";
    };
    const show = () => verify();
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    window.addEventListener("online", show);
    document.addEventListener("visibilitychange", visible);
    const storage = (e) => {
      if (owner && e.key === "portal-auth-changed") expire("登录已退出。");
    };
    window.addEventListener("storage", storage);
    const warn = (e) => {
      if (dirty.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    if (owner && window.parent !== window)
      window.parent.addEventListener("beforeunload", warn);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("online", show);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("storage", storage);
      window.removeEventListener("beforeunload", warn);
      if (owner && window.parent !== window)
        window.parent.removeEventListener("beforeunload", warn);
    };
  }, [expire]);
  useEffect(() => {
    const change = () =>
      setFull(
        !!document.fullscreenElement ||
          root.current?.classList.contains("page-fullscreen"),
      );
    document.addEventListener("fullscreenchange", change);
    const key = (e) => {
      if (e.key === "Escape") exitFull();
    };
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("fullscreenchange", change);
      window.removeEventListener("keydown", key);
    };
  }, []);
  function exitFull() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    root.current?.classList.remove("page-fullscreen");
    if (owner && parent !== window)
      parent.postMessage(
        { type: "qizhan-board-fullscreen", active: false },
        location.origin,
      );
    setFull(false);
  }
  async function fullscreen() {
    if (full) {
      exitFull();
      return;
    }
    try {
      await root.current.requestFullscreen();
      setFull(true);
    } catch {
      root.current.classList.add("page-fullscreen");
      if (owner && parent !== window)
        parent.postMessage(
          { type: "qizhan-board-fullscreen", active: true },
          location.origin,
        );
      setFull(true);
    }
  }
  function edit(kind, target) {
    setTitle(target?.title || "");
    setError("");
    setModal({ kind, target });
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      const kind = modal.kind,
        target = modal.target;
      if (kind === "project") {
        const p = await request("projects", {
          method: "POST",
          body: JSON.stringify({ title }),
        });
        await loadProjects();
        await openProject(p);
      }
      if (kind === "board") {
        const b = await request(`projects/${project.id}/boards`, {
          method: "POST",
          body: JSON.stringify({ title }),
        });
        setBoards(await request(`projects/${project.id}/boards`));
        await openBoard(b);
        await loadProjects();
      }
      if (kind === "rename-project") {
        await request(`projects/${target.id}`, {
          method: "PATCH",
          body: JSON.stringify({ title }),
        });
        await loadProjects();
        if (project?.id === target.id) setProject({ ...target, title });
      }
      if (kind === "rename-board") {
        await request(`boards/${target.id}`, {
          method: "PATCH",
          body: JSON.stringify({ title }),
        });
        setBoards(await request(`projects/${project.id}/boards`));
        if (board?.id === target.id) setBoard({ ...target, title });
      }
      if (kind === "delete-project") {
        if (!guard()) return;
        await request(`projects/${target.id}`, { method: "DELETE" });
        if (project?.id === target.id) {
          setBoard(null);
          setProject(null);
          setBoards([]);
        }
        await loadProjects();
      }
      if (kind === "delete-board") {
        if (!guard()) return;
        await request(`boards/${target.id}`, { method: "DELETE" });
        if (board?.id === target.id) setBoard(null);
        setBoards(await request(`projects/${project.id}/boards`));
      }
      if (kind === "nickname") {
        await request("session", {
          method: "PATCH",
          body: JSON.stringify({ name: title }),
        });
        setSession({ ...session, name: title });
      }
      setModal(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  if (fatal)
    return (
      <div className="board-locked">
        <h1>无法继续访问</h1>
        <p role="alert">{fatal}</p>
        <p>请重新打开有效的分享链接{owner ? "或返回栖站登录" : ""}。</p>
        {owner && (
          <a href="/" target="_top">
            返回栖站
          </a>
        )}
      </div>
    );
  return (
    <div className="board-shell" ref={root}>
      <header className="board-header">
        <div className="board-heading">
          <span className="board-eyebrow">
            {owner ? "栖站 · 一起画" : "共享创作空间"}
          </span>
          <h1>{board?.title || project?.title || "协作白板"}</h1>
        </div>
        <div className="board-actions">
          {board && session?.scope !== "board" && (
            <Button
              size="small"
              onClick={() => {
                if (guard()) {
                  setBoard(null);
                  dirty.current = false;
                  if (project)
                    request(`projects/${project.id}/boards`)
                      .then(setBoards)
                      .catch((e) => setError(e.message));
                }
              }}
            >
              返回项目
            </Button>
          )}
          {owner && board && (
            <Button
              size="small"
              onClick={() =>
                setShare({
                  scope: "board",
                  target: board.id,
                  title: board.title,
                })
              }
            >
              分享白板
            </Button>
          )}
          {!owner && session && (
            <Button
              size="small"
              onClick={() => {
                setTitle(session.name);
                setModal({ kind: "nickname" });
              }}
            >
              昵称：{session.name}
            </Button>
          )}
          <Button size="small" onClick={fullscreen}>
            {full ? "退出全屏" : "全屏"}
          </Button>
        </div>
      </header>
      {error && (
        <p className="board-error" role="alert">
          {error}
        </p>
      )}
      {!session ? (
        <p className="board-loading">正在打开画室…</p>
      ) : board ? (
        <Canvas
          key={board.id}
          board={board}
          session={session}
          onDirty={(v) => (dirty.current = v)}
          onFatal={expire}
        />
      ) : (
        <div className="board-workspace">
          <aside className="project-sidebar">
            <div className="section-heading">
              <h2>{owner ? "我的项目" : "分享的项目"}</h2>
              {owner && (
                <Button size="small" onClick={() => edit("project")}>
                  新建项目
                </Button>
              )}
            </div>
            <div className="project-list">
              {projects.map((p) => (
                <button
                  key={p.id}
                  className={
                    "project-entry" + (project?.id === p.id ? " selected" : "")
                  }
                  onClick={() => openProject(p)}
                >
                  <strong>{p.title}</strong>
                  <span>{p.count} 张白板</span>
                </button>
              ))}
            </div>
            {owner && (
              <a
                className="legacy-drawing"
                href="/draw/?legacy=1"
                target="_top"
              >
                打开原 Drawnix 白板 ↗<small>原有内容仍在这里</small>
              </a>
            )}
          </aside>
          <section className="board-gallery">
            <div className="section-heading">
              <div>
                <h2>{project?.title || "给想法留一块画布"}</h2>
                <p>
                  {project
                    ? "每张白板独立保存，可以和朋友一起画。"
                    : "创建项目，再把草图、流程和灵感分到不同白板。"}
                </p>
              </div>
              {project && (
                <div className="board-actions">
                  <Button size="small" onClick={() => openProject(project)}>
                    刷新白板
                  </Button>
                  {(owner || session.role === "edit") && (
                    <Button type="primary" onClick={() => edit("board")}>
                      新建白板
                    </Button>
                  )}
                  {owner && (
                    <>
                      <Button
                        onClick={() =>
                          setShare({
                            scope: "project",
                            target: project.id,
                            title: project.title,
                          })
                        }
                      >
                        分享项目
                      </Button>
                      <Button
                        size="small"
                        onClick={() => edit("rename-project", project)}
                      >
                        重命名项目
                      </Button>
                      <Button
                        size="small"
                        danger
                        onClick={() => edit("delete-project", project)}
                      >
                        删除项目
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
            {project ? (
              <div className="board-grid">
                {boards.map((b) => (
                  <article className="board-card" key={b.id}>
                    <button className="board-open" onClick={() => openBoard(b)}>
                      <div className="board-card-preview" aria-hidden="true">
                        <CompassIcon size={48} />
                      </div>
                      <h3>{b.title}</h3>
                      <p>
                        {b.revision ? "已有创作" : "空白画布"} ·{" "}
                        {new Date(b.updated * 1000).toLocaleDateString()}
                      </p>
                    </button>
                    {owner && (
                      <div className="board-card-actions">
                        <Button
                          size="small"
                          onClick={() =>
                            setShare({
                              scope: "board",
                              target: b.id,
                              title: b.title,
                            })
                          }
                        >
                          分享
                        </Button>
                        <Button
                          size="small"
                          onClick={() => edit("rename-board", b)}
                        >
                          重命名
                        </Button>
                        <Button
                          size="small"
                          danger
                          onClick={() => edit("delete-board", b)}
                        >
                          删除
                        </Button>
                      </div>
                    )}
                  </article>
                ))}
                {!boards.length && (
                  <div className="board-empty">
                    从第一张白板开始。
                    <br />
                    {session.role === "view"
                      ? "项目主人还没有添加白板。"
                      : "可以画图、写字、插入图片，也可以分享给朋友一起创作。"}
                  </div>
                )}
              </div>
            ) : (
              <div className="board-empty">
                <span aria-hidden="true">
                  <LeafIcon size={64} />
                </span>
                <p>一个项目，一组想法。</p>
                {owner && (
                  <Button type="primary" onClick={() => edit("project")}>
                    创建第一个项目
                  </Button>
                )}
              </div>
            )}
          </section>
        </div>
      )}
      <Modal
        open={!!modal}
        typewriter={false}
        title={
          modal?.kind?.startsWith("delete")
            ? "确认删除"
            : modal?.kind === "nickname"
              ? "设置协作昵称"
              : modal?.kind?.startsWith("rename")
                ? "修改名称"
                : modal?.kind === "project"
                  ? "新建项目"
                  : "新建白板"
        }
        onClose={() => !busy && setModal(null)}
        footer={
          <>
            <Button disabled={busy} onClick={() => setModal(null)}>
              取消
            </Button>
            <Button
              type="primary"
              danger={modal?.kind?.startsWith("delete")}
              loading={busy}
              disabled={!modal?.kind?.startsWith("delete") && !title.trim()}
              onClick={submit}
            >
              确认
            </Button>
          </>
        }
      >
        {modal?.kind?.startsWith("delete") ? (
          <p>
            删除“{modal.target.title}
            ”后，共享访问也会失效。请先导出需要保留的内容。
          </p>
        ) : (
          <Input
            autoFocus
            aria-label="名称"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={modal?.kind === "nickname" ? 32 : 100}
            placeholder="起一个容易辨认的名字"
          />
        )}
        {error && (
          <p role="alert" className="board-error">
            {error}
          </p>
        )}
      </Modal>
      {share && <ShareDialog {...share} onClose={() => setShare(null)} />}
    </div>
  );
}
function Canvas({ board, session, onDirty, onFatal }) {
  const [api, setAPI] = useState(null),
    [status, setStatus] = useState("正在连接…"),
    [peers, setPeers] = useState([]),
    [pen, setPen] = useState(false);
  const connection = useRef(null);
  useEffect(() => {
    if (!api) return;
    const c = new BoardConnection({
      api,
      request,
      base,
      id: board.id,
      name: session.name,
      onFatal,
      onStatus: (message, dirty, list) => {
        if (message) setStatus(message);
        onDirty(dirty);
        if (list) setPeers(list);
      },
    });
    connection.current = c;
    return () => {
      c.dispose();
      connection.current = null;
    };
  }, [api, board.id]);
  useEffect(() => {
    if (connection.current) {
      connection.current.name = session.name;
      connection.current.presence(null);
    }
  }, [session.name]);
  function exportBoard() {
    if (!api) return;
    const blob = new Blob(
      [
        serializeAsJSON(
          api.getSceneElementsIncludingDeleted(),
          api.getAppState(),
          api.getFiles(),
          "local",
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = board.title.replace(/[\\/:*?"<>|]/g, "_") + ".excalidraw";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const readOnly = !session.owner && session.role === "view";
  return (
    <div className="canvas-shell">
      <div className="canvas-status">
        <span role="status">{status}</span>
        <div className="board-actions">
          <span
            className="collaborator-count"
            title={peers.map((p) => p.name).join("、")}
          >
            {peers.length || 1} 人在线
          </span>
          {!readOnly && (
            <Button
              size="small"
              aria-pressed={pen}
              onClick={() => {
                api?.updateScene({
                  appState: { penMode: !pen, penDetected: true },
                  captureUpdate: CaptureUpdateAction.NEVER,
                });
                setPen(!pen);
              }}
            >
              {pen ? "手写笔模式：开" : "手写笔模式"}
            </Button>
          )}
          <Button size="small" onClick={() => connection.current?.retry()}>
            重新同步
          </Button>
          <Button size="small" onClick={exportBoard}>
            导出备份
          </Button>
        </div>
      </div>
      <div
        className="collaborative-canvas"
        onPointerDownCapture={(e) => {
          if (e.pointerType === "pen" && !pen) {
            setPen(true);
            api?.updateScene({
              appState: { penMode: true, penDetected: true },
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          }
        }}
      >
        <Excalidraw
          excalidrawAPI={setAPI}
          name={board.title}
          langCode="zh-CN"
          isCollaborating={true}
          viewModeEnabled={readOnly || !connection.current?.initialized}
          validateEmbeddable={false}
          onChange={(elements) => connection.current?.change(elements)}
          onPointerUpdate={({ pointer, button }) =>
            connection.current?.presence(
              pointer,
              button,
              api?.getAppState().selectedElementIds,
            )
          }
          initialData={{
            appState: {
              viewBackgroundColor: "#fffef9",
              currentItemFontFamily: 1,
            },
          }}
          UIOptions={{
            canvasActions: {
              loadScene: !readOnly,
              saveToActiveFile: false,
              export: { saveFileToDisk: true },
              toggleTheme: true,
            },
          }}
        >
          <MainMenu>
            <MainMenu.DefaultItems.LoadScene />
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.Export />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            <MainMenu.DefaultItems.ToggleTheme />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>
        </Excalidraw>
      </div>
    </div>
  );
}
function ShareDialog({ scope, target, title, onClose }) {
  const [role, setRole] = useState("edit"),
    [days, setDays] = useState("7"),
    [shares, setShares] = useState([]),
    [link, setLink] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false);
  const load = () =>
    request(`shares?scope=${scope}&target=${target}`).then(setShares);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [scope, target]);
  async function create() {
    setBusy(true);
    setError("");
    try {
      const data = await request("shares", {
        method: "POST",
        body: JSON.stringify({ scope, target, role, days: Number(days) }),
      });
      setLink(data.url);
      setCopied(false);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      typewriter={false}
      title={"分享" + (scope === "project" ? "项目" : "白板")}
      onClose={onClose}
      footer={<Button onClick={onClose}>完成</Button>}
    >
      <div className="share-content">
        <p>
          <strong>{title}</strong>
        </p>
        <p>
          {scope === "project"
            ? "朋友可访问这个项目内的全部白板，包括之后新建的白板。可编辑链接还允许新建白板。"
            : "朋友只能访问这一张白板。"}
        </p>
        <label>
          权限
          <Select
            aria-label="分享权限"
            value={role}
            onChange={setRole}
            options={[
              { key: "edit", label: "可编辑 · 一起绘画" },
              { key: "view", label: "只读 · 实时观看" },
            ]}
          />
        </label>
        <label>
          有效期
          <Select
            aria-label="分享有效期"
            value={days}
            onChange={setDays}
            options={[
              { key: "1", label: "1 天" },
              { key: "7", label: "7 天" },
              { key: "30", label: "30 天" },
              { key: "0", label: "长期有效，直到撤销" },
            ]}
          />
        </label>
        <Button type="primary" loading={busy} onClick={create}>
          生成分享链接
        </Button>
        {link && (
          <div className="share-link">
            <Input aria-label="分享链接" readOnly value={link} />
            <Button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  setCopied(true);
                } catch {
                  setError("请选中上方链接手动复制。");
                }
              }}
            >
              {copied ? "已复制" : "复制链接"}
            </Button>
            <small>
              链接只在创建时显示，请复制保存。持有此链接的人可以按所选权限访问。
            </small>
          </div>
        )}
        {error && (
          <p className="board-error" role="alert">
            {error}
          </p>
        )}
        <h3>已有分享</h3>
        <div className="share-list">
          {shares.map((s) => (
            <div className="share-record" key={s.id}>
              <span>
                {s.role === "edit" ? "可编辑" : "只读"} ·{" "}
                {s.revoked
                  ? "已撤销"
                  : s.expires && s.expires < Date.now() / 1000
                    ? "已过期"
                    : s.expires
                      ? new Date(s.expires * 1000).toLocaleDateString() +
                        " 到期"
                      : "长期有效"}
              </span>
              {!s.revoked && (
                <Button
                  size="small"
                  danger
                  onClick={async () => {
                    try {
                      await request(`shares/${s.id}`, { method: "DELETE" });
                      await load();
                      setLink("");
                    } catch (e) {
                      setError(e.message);
                    }
                  }}
                >
                  撤销
                </Button>
              )}
            </div>
          ))}
          {!shares.length && <p>还没有创建分享链接。</p>}
        </div>
      </div>
    </Modal>
  );
}
createRoot(document.getElementById("board-app")).render(<App />);
