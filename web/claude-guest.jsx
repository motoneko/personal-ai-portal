import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Button, Card } from "animal-island-ui";
import "animal-island-ui/style";
import { TerminalView } from "./claude.jsx";
import { readAPIResponse } from "./api-response.js";
import "./claude-sharing.css";

const expired = () => window.dispatchEvent(new Event("portal-session-expired"));
async function call(op, post = false, signal) {
  const res = await fetch("api/" + op, {
    signal,
    method: post ? "POST" : "GET",
    headers: post
      ? { "Content-Type": "application/json" }
      : { Accept: "application/json" },
    body: post ? "{}" : undefined,
  });
  return readAPIResponse(res, expired);
}
function contextAPI(path, options) {
  if (
    path !== "claude/sessions/shared/context" &&
    path !== "claude/sessions/shared/context?probe=1"
  )
    throw Error("仅支持分享会话");
  return call(
    path.endsWith("?probe=1") ? "context?probe=1" : "context",
    false,
    options?.signal,
  );
}
function Guest() {
  const [info, setInfo] = useState(null),
    [message, show] = useState(""),
    [left, leave] = useState(""),
    [pending, set] = useState(false),
    [nonce, retry] = useState(0);
  const done = useRef(false);
  function end(reason) {
    done.current = true;
    setInfo(null);
    leave(reason);
  }
  useEffect(() => {
    const revoke = () => end("分享已撤销或已过期，请联系分享者。");
    const restore = (e) => {
      if (e.persisted) location.reload();
    };
    window.addEventListener("portal-session-expired", revoke);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("portal-session-expired", revoke);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  useEffect(() => {
    if (left) return;
    const ctrl = new AbortController();
    let t;
    async function refresh() {
      try {
        const data = await call("info", false, ctrl.signal);
        if (done.current || ctrl.signal.aborted) return;
        setInfo(data);
        show("");
      } catch (e) {
        if (!ctrl.signal.aborted) show(e.message);
      }
      if (!done.current && !ctrl.signal.aborted) t = setTimeout(refresh, 8000);
    }
    refresh();
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [left, nonce]);
  async function command(action) {
    set(true);
    show("");
    try {
      await call(action, true);
      if (action === "leave") end("已退出分享。服务器上的任务会继续运行。");
      else retry((n) => n + 1);
    } catch (e) {
      show(e.message);
    } finally {
      set(false);
    }
  }
  if (left)
    return (
      <main className="cs-guest">
        <Card>
          <h2>已离开会话</h2>
          <p>{left}</p>
        </Card>
      </main>
    );
  return (
    <main className="cs-guest claude-workspace">
      <header>
        <div>
          <small>
            栖站 · {info?.control ? "完整操作" : info ? "仅查看" : "访客"}
          </small>
          <h1>{info?.title || "分享会话"}</h1>
        </div>
        <Button
          size="small"
          disabled={pending}
          onClick={() => command("leave")}
        >
          退出分享
        </Button>
      </header>
      {info && (
        <p className="muted">
          有效至 {new Date(info.expires * 1000).toLocaleString("zh-CN")}。
          {info.control
            ? "与分享者共用终端，输入和输出对双方可见。"
            : "可查看和复制内容，输入功能已关闭。"}
        </p>
      )}
      {message && (
        <p role="alert">
          {message}{" "}
          <Button size="small" onClick={() => retry((n) => n + 1)}>
            重新连接
          </Button>
        </p>
      )}
      <Card className="claude-stage">
        {!info ? (
          "正在连接…"
        ) : info.active ? (
          <TerminalView
            api={contextAPI}
            terminal={{ id: "shared", kind: "session" }}
            guest
            readOnly={!info.control}
            reconnectSignal={nonce}
            onError={show}
            onFinished={() => {
              setInfo((v) => v && { ...v, active: false });
              retry((n) => n + 1);
            }}
          />
        ) : (
          <div className="cs-wait">
            <h2>{info.busy ? "执行器正在使用中" : "终端尚未运行"}</h2>
            {info.control && !info.busy ? (
              <Button disabled={pending} onClick={() => command("start")}>
                打开分享会话
              </Button>
            ) : (
              <p>等待分享者启动此会话，页面会自动连接。</p>
            )}
          </div>
        )}
      </Card>
    </main>
  );
}
createRoot(document.getElementById("app")).render(<Guest />);
