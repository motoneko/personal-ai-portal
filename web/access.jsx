import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Button, Card, Title, Input, Background, Tag } from "animal-island-ui";
import {
  HomeIcon,
  FlowerIcon,
  LockIcon,
  ArrowRightIcon,
  LeafIcon,
} from "naive-icons";
import "animal-island-ui/style";
import "./access.css";
import ThemePicker from "./theme-picker.jsx";
const go = (path) => location.assign(path);
async function api(route, options = {}) {
  const response = await fetch("/portal-api/" + route, {
    credentials: "same-origin",
    ...options,
    headers: { "Content-Type": "application/json" },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求暂时不可用");
  return data;
}
function Recovery() {
  const token = useRef(location.hash.slice(1));
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function inspect() {
    try {
      setData(
        await api(
          token.current.startsWith("guard.")
            ? "guard-recovery/inspect"
            : "recovery/inspect",
          {
            method: "POST",
            body: { token: token.current },
          },
        ),
      );
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => {
    inspect();
  }, []);
  useEffect(() => {
    if (!data || !["pending", "processing"].includes(data.status) || error)
      return;
    const id = setInterval(inspect, 3000);
    return () => clearInterval(id);
  }, [data?.status, error]);
  async function confirm() {
    setBusy(true);
    try {
      setData(
        await api(
          token.current.startsWith("guard.")
            ? "guard-recovery/redeem"
            : "recovery/redeem",
          {
            method: "POST",
            body: { token: token.current },
          },
        ),
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-wrap">
      <Card className="login-card">
        <Title color="app-yellow" size="small">
          邮件解封确认
        </Title>
        <h1>恢复访问</h1>
        {error ? (
          <p role="alert">{error}</p>
        ) : !data ? (
          <p role="status">正在验证邮件链接…</p>
        ) : (
          <>
            <p>
              来源 IP：<strong>{data.ip}</strong>
            </p>
            {data.status === "ready" ? (
              <>
                <p>
                  {data.scope
                    ? `事件 #${data.incident}：${data.reason}。确认后将此事件记为误封，并解除它仍有效的封禁；不会解除后来发生的其他封禁。路径拒绝和仅告警事件只登记误报，不关闭防护。`
                    : "仅解除这个 IP 当前的一次登录封禁，不修改密码或关闭防护。请确认这是你要恢复的来源。"}
                </p>
                <Button
                  id="confirm-recovery"
                  type="primary"
                  loading={busy}
                  onClick={confirm}
                >
                  确认解封此 IP
                </Button>
              </>
            ) : ["pending", "processing"].includes(data.status) ? (
              <p role="status">
                解封申请已提交，通常在一分钟内完成，请保持此页面打开。
              </p>
            ) : data.status === "done" ? (
              <>
                <p role="status">
                  {data.scope ? "此事件已处理。其他封禁和后续异常尝试仍会触发防护。" : "已解除封禁，可以重新登录。后续异常尝试仍会触发防护。"}
                </p>
                <Button type="primary" onClick={() => go("/portal-login/")}>
                  前往登录
                </Button>
              </>
            ) : (
              <p role="alert">
                此申请已失效或未能完成。可通过 SSH 解封，或等待封禁自动到期。
              </p>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
function Login() {
  const [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("login", { method: "POST", body: { password } });
      const raw = new URLSearchParams(location.search).get("next");
      let target = location.pathname.startsWith("/portal-login")
        ? "/"
        : location.pathname + location.search;
      if (raw && /^[a-z][a-z0-9-]*$/i.test(raw)) target = "/" + raw + "/";
      else if (
        raw?.startsWith("/") &&
        !raw.startsWith("//") &&
        !raw.includes("\\")
      )
        target = raw;
      location.replace(target);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <div className="login-wrap">
      <Card pattern="app-teal" className="login-art">
        <HomeIcon size={130} />
        <Title color="app-yellow" variant="ribbon">
          欢迎回家，岛主
        </Title>
        <p>
          你的私人空间，
          <br />
          都在这里等你回来。
        </p>
        <FlowerIcon size={45} />
      </Card>
      <Card className="login-card">
        <Tag color="app-teal">PRIVATE ISLAND</Tag>
        <h1>打开你的小岛</h1>
        <p>输入空间密码，继续你的探索。</p>
        <form id="login-form" onSubmit={submit}>
          <label htmlFor="password">空间密码</label>
          <Input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            minLength={10}
            required
            size="large"
            prefix={<LockIcon size={22} />}
            placeholder="只有你知道的登岛口令"
          />
          <Button
            htmlType="submit"
            type="primary"
            block
            size="large"
            loading={busy}
            icon={<ArrowRightIcon size={22} />}
          >
            解锁小岛
          </Button>
          {error && (
            <div id="login-error" role="alert" className="error-text">
              {error}
            </div>
          )}
        </form>
      </Card>
    </div>
  );
}

createRoot(document.getElementById("app")).render(
  <Background>
    <div className="access-shell">
      <header>
        <a href="/" className="brand">
          <LeafIcon size={34} />
          <strong>栖站</strong>
        </a>
        <ThemePicker />
      </header>
      {location.pathname === "/portal-login/recover/" ? (
        <Recovery />
      ) : (
        <Login />
      )}
    </div>
  </Background>,
);
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/portal-sw.js").catch(() => {});
