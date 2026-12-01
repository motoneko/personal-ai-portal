import React, { useEffect, useRef, useState } from "react";
import { Button, Select, Tag } from "animal-island-ui";

const stateLabel = {
  writing: "正在整理讲解",
  voicing: "正在生成语音",
  ready: "可以收听",
  failed: "生成未完成",
};
const pending = (job) => job && ["writing", "voicing"].includes(job.state);
function readPosition(id) {
  try {
    return Number(localStorage.getItem("portal.listen." + id)) || 0;
  } catch {
    return 0;
  }
}

export default function NoteListening({ api, note }) {
  const requestedLesson = useRef(
    new URLSearchParams(location.search).get("listen") || "",
  );
  const [open, setOpen] = useState(() =>
    /^[a-f0-9]{64}$/.test(requestedLesson.current),
  );
  const [plan, setPlan] = useState(null);
  const [part, setPart] = useState(0);
  const [jobs, setJobs] = useState([]);
  const [job, setJob] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [confirm, setConfirm] = useState(false);
  const audio = useRef(null);
  const lastSaved = useRef(0);
  const current = useRef(null);
  current.current = job;
  const active = jobs.find(pending);
  const readyID = job?.state === "ready" ? job.id : "";

  useEffect(() => {
    setPlan(null);
    setPart(0);
    setError("");
    if (!open || !note) return;
    const controller = new AbortController();
    api("listen?path=" + encodeURIComponent(note.path), {
      signal: controller.signal,
    })
      .then(setPlan)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [open, note?.path, note?.updated]);
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    let timer;
    const refresh = async () => {
      try {
        const next = await api("listen");
        if (stopped) return;
        setJobs(next);
        const selected = current.current;
        if (selected) {
          const update = next.find((j) => j.id === selected.id);
          if (update) setJob(update);
        } else if (requestedLesson.current) {
          const target = next.find((j) => j.id === requestedLesson.current);
          if (target) setJob(target);
          else setError("邮件对应的讲解已删除或暂不可用，可重新生成。");
          requestedLesson.current = "";
        }
      } catch (e) {
        if (!stopped) setError(e.message);
      }
      if (!stopped) timer = setTimeout(refresh, 4000);
    };
    refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [open]);

  function savePosition() {
    const el = audio.current;
    if (!el || !readyID) return;
    try {
      localStorage.setItem("portal.listen." + readyID, String(el.currentTime));
    } catch {
      /* storage unavailable */
    }
  }
  function positionState() {
    const el = audio.current;
    if (
      el &&
      navigator.mediaSession?.setPositionState &&
      Number.isFinite(el.duration) &&
      el.duration > 0
    ) {
      try {
        navigator.mediaSession.setPositionState({
          duration: el.duration,
          playbackRate: el.playbackRate,
          position: Math.min(el.currentTime, el.duration),
        });
      } catch {
        /* platform support varies */
      }
    }
  }
  useEffect(() => {
    if (!readyID) return;
    const el = audio.current;
    const session = navigator.mediaSession;
    if (session && typeof MediaMetadata !== "undefined") {
      session.metadata = new MediaMetadata({
        title: job.title,
        artist: "栖站 · 听笔记",
        artwork: [
          {
            src: "/portal-assets/island-app-icon.png",
            sizes: "1024x1024",
            type: "image/png",
          },
        ],
      });
      const actions = {
        play: () => el.play().catch(() => setError("请回到页面点播放")),
        pause: () => el.pause(),
        seekbackward: (e) => {
          el.currentTime = Math.max(0, el.currentTime - (e.seekOffset || 15));
        },
        seekforward: (e) => {
          if (Number.isFinite(el.duration))
            el.currentTime = Math.min(
              el.duration,
              el.currentTime + (e.seekOffset || 15),
            );
        },
        seekto: (e) => {
          if (Number.isFinite(e.seekTime)) el.currentTime = e.seekTime;
        },
      };
      for (const [action, handler] of Object.entries(actions))
        try {
          session.setActionHandler(action, handler);
        } catch {
          /* unsupported action */
        }
    }
    const save = () => {
      try {
        localStorage.setItem(
          "portal.listen." + readyID,
          String(el.currentTime),
        );
      } catch {}
    };
    const leave = (event) => {
      if (!el.paused && !el.ended) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", leave);
    return () => {
      save();
      el.pause();
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", leave);
      if (session) {
        for (const action of [
          "play",
          "pause",
          "seekbackward",
          "seekforward",
          "seekto",
        ])
          try {
            session.setActionHandler(action, null);
          } catch {}
        session.metadata = null;
        session.playbackState = "none";
      }
    };
  }, [readyID]);
  useEffect(() => {
    if (audio.current) {
      audio.current.playbackRate = speed;
      positionState();
    }
  }, [speed, readyID]);

  async function generate() {
    setBusy(true);
    setError("");
    setConfirm(false);
    try {
      const next = await api("listen", {
        method: "POST",
        body: { path: note.path, source: plan.source, part },
      });
      setJob(next);
      setJobs(await api("listen"));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    setError("");
    try {
      const result = await api("listen", {
        method: "DELETE",
        body: { id: job.id },
      });
      if (!result.cancelling) {
        audio.current?.pause();
        setJob(null);
      }
      setConfirm(false);
      setJobs(await api("listen"));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="note-listening" aria-label="听笔记">
      <Button onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? "收起听笔记" : "听笔记"}
      </Button>
      <div hidden={!open} className="listening-panel">
        <div className="listening-intro">
          <h2>让笔记讲给你听</h2>
          <p>
            先选章节，再生成讲解。代码讲思路，公式讲含义；AI
            讲解可能有误，可对照原文和讲稿核实。
          </p>
        </div>
        {note ? (
          plan ? (
            <>
              <label>当前笔记的章节</label>
              <Select
                aria-label="讲解章节"
                value={String(part)}
                onChange={(key) => setPart(Number(key))}
                options={plan.parts.map((p) => ({
                  key: String(p.index),
                  label: `${p.index + 1}. ${p.title}（约 ${Math.ceil(p.bytes / 3)} 字${p.available ? "" : "，块过大"}）`,
                }))}
              />
              <Button
                type="primary"
                disabled={
                  busy ||
                  !!active ||
                  !plan.configured ||
                  !plan.parts[part]?.available
                }
                onClick={generate}
              >
                {busy ? "正在提交…" : "生成本章讲解与音频"}
              </Button>
              {!plan.configured && (
                <p role="status">语音或 AI 服务暂未配置。</p>
              )}
              <p className="muted">
                讲稿使用你的 Sub2API 额度；新语音由 MiniMax
                播报男声合成，单独计费。
                生成可能需要几分钟，任务在服务器继续执行，可稍后回来；重复生成同一章节会复用结果。
              </p>
              {plan.emailNotifications && (
                <p className="listen-email-notice">
                  讲解与音频全部完成后，会发送邮件通知你，关闭页面也能收到。
                </p>
              )}
            </>
          ) : (
            <p>正在读取章节…</p>
          )
        ) : (
          <p>选择一篇笔记开始，也可以收听已保存的讲解。</p>
        )}
        {!!jobs.length && (
          <>
            <label>已保存的讲解</label>
            <Select
              aria-label="已保存的讲解"
              value={job?.id || ""}
              onChange={(id) => {
                setConfirm(false);
                setJob(jobs.find((j) => j.id === id));
              }}
              options={jobs.map((j) => ({
                key: j.id,
                label: `${j.title} · ${stateLabel[j.state]}`,
              }))}
              placeholder="选择一篇讲解"
            />
          </>
        )}
        {active && active.id !== job?.id && (
          <Button onClick={() => setJob(active)}>查看正在生成的任务</Button>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      {job && (
        <div className="listening-player">
          <div className="listening-title">
            <strong>{job.title}</strong>
            <Tag color={job.state === "ready" ? "app-green" : "app-yellow"}>
              {stateLabel[job.state]}
            </Tag>
          </div>
          {job.errorMessage && <p role="status">{job.errorMessage}</p>}
          {readyID && (
            <>
              <audio
                ref={audio}
                key={readyID}
                controls
                preload="metadata"
                src={`/portal-api/listen/audio/${readyID}`}
                onLoadedMetadata={() => {
                  const el = audio.current;
                  el.playbackRate = speed;
                  const saved = readPosition(readyID);
                  if (saved > 0 && saved < el.duration - 2)
                    el.currentTime = saved;
                  positionState();
                }}
                onPlay={() => {
                  try {
                    if (navigator.audioSession)
                      navigator.audioSession.type = "playback";
                  } catch {}
                  if (navigator.mediaSession)
                    navigator.mediaSession.playbackState = "playing";
                  setError("");
                  positionState();
                }}
                onSeeked={() => {
                  savePosition();
                  positionState();
                }}
                onPause={() => {
                  savePosition();
                  if (navigator.mediaSession)
                    navigator.mediaSession.playbackState = "paused";
                }}
                onTimeUpdate={() => {
                  positionState();
                  if (Date.now() - lastSaved.current > 3000) {
                    savePosition();
                    lastSaved.current = Date.now();
                  }
                }}
                onEnded={() => {
                  try {
                    localStorage.removeItem("portal.listen." + readyID);
                  } catch {}
                  if (navigator.mediaSession)
                    navigator.mediaSession.playbackState = "paused";
                }}
                onError={() =>
                  setError("音频加载失败，请检查网络和登录状态后重新选择讲解。")
                }
              />
              <div className="listening-speed">
                <span>播放速度</span>
                <Select
                  aria-label="播放速度"
                  value={String(speed)}
                  onChange={(key) => setSpeed(Number(key))}
                  options={[0.75, 1, 1.25, 1.5, 2].map((v) => ({
                    key: String(v),
                    label: v + " 倍",
                  }))}
                />
              </div>
              <p className="muted">
                点播放后可锁屏收听。保留此页面；切换网站页面或退出 App
                可能停止播放。
              </p>
            </>
          )}
          <div hidden={!open}>
            {job.script && (
              <details className="listening-script">
                <summary>查看讲稿</summary>
                <p>{job.script}</p>
              </details>
            )}
            {confirm ? (
              <div className="listening-actions">
                <span>{pending(job) ? "取消生成？" : "删除讲稿和音频？"}</span>
                <Button disabled={busy} onClick={remove}>
                  确认
                </Button>
                <Button onClick={() => setConfirm(false)}>保留</Button>
              </div>
            ) : (
              <Button
                size="small"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                {pending(job) ? "取消生成" : "删除这篇讲解"}
              </Button>
            )}
            {job.state === "failed" && (
              <p className="muted">
                重新选择原笔记的同一章节，再点生成即可重试；已生成的讲稿会复用。
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
