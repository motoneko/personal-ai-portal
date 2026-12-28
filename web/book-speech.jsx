import React, { useEffect, useRef, useState } from "react";
import {
  HeadphonesIcon,
  PlayIcon,
  PauseIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
} from "naive-icons";

function sections(text) {
  const chunks = [];
  for (const sentence of text.match(/[^。！？.!?；;\n]+[。！？.!?；;]*/gu) ||
    []) {
    const letters = Array.from(sentence.trim());
    for (let i = 0; i < letters.length; i += 150)
      chunks.push(letters.slice(i, i + 150).join(""));
  }
  return chunks;
}
function setting(key, fallback) {
  try {
    return localStorage.getItem("books.speech." + key) || fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem("books.speech." + key, String(value));
  } catch {}
}

export default function Speech({
  id,
  scroller,
  pdf,
  page,
  ready,
  total,
  jump,
  failed,
}) {
  const engine = window.speechSynthesis;
  const [expanded, expand] = useState(false);
  const [voices, list] = useState([]);
  const [voice, select] = useState(() => setting("voice", ""));
  const [rate, speed] = useState(() => Number(setting("speed", 1)));
  const [playing, play] = useState(false);
  const [line, focus] = useState(0);
  const [parts, load] = useState(null);
  const [message, status] = useState("");
  const nextPage = useRef(0),
    active = useRef(null);
  const key = id + ".position";
  function cancel() {
    if (active.current) {
      active.current = null;
      engine?.cancel();
    }
  }
  function pause() {
    nextPage.current = 0;
    cancel();
    play(false);
  }
  function speak(i, lines = parts, options = {}) {
    if (!lines?.[i]) return;
    cancel();
    status("");
    const u = new SpeechSynthesisUtterance(lines[i]);
    const chosen = voices.find((v) => v.voiceURI === (options.voice ?? voice));
    if (chosen) {
      u.voice = chosen;
      u.lang = chosen.lang;
    } else
      u.lang = /[\u3040-\u30ff]/.test(lines[i])
        ? "ja-JP"
        : /[\u3400-\u9fff]/.test(lines[i])
          ? "zh-CN"
          : /[a-z]/i.test(lines[i])
            ? "en-US"
            : navigator.language;
    u.rate = options.rate ?? rate;
    u.onend = () => {
      if (active.current !== u) return;
      active.current = null;
      if (i + 1 < lines.length) {
        speak(i + 1, lines, options);
        return;
      }
      if (page < total) {
        nextPage.current = page + 1;
        jump(page + 1);
      } else {
        play(false);
        status("本书已读完");
        save(key, "");
      }
    };
    u.onerror = () => {
      if (active.current !== u) return;
      active.current = null;
      play(false);
      status("朗读中断，请点播放继续，或切换系统语音。");
    };
    focus(i);
    save(key, page + ":" + i);
    active.current = u;
    play(true);
    try {
      engine.speak(u);
    } catch {
      u.onerror();
    }
  }
  function move(i) {
    if (playing) speak(i);
    else {
      focus(i);
      save(key, page + ":" + i);
      status("");
    }
  }
  useEffect(() => {
    if (!engine) return;
    const refresh = () =>
      list(engine.getVoices().filter((v) => v.localService !== false));
    refresh();
    engine.addEventListener?.("voiceschanged", refresh);
    window.addEventListener("pagehide", pause);
    return () => {
      cancel();
      engine.removeEventListener?.("voiceschanged", refresh);
      window.removeEventListener("pagehide", pause);
    };
  }, []);
  useEffect(() => {
    let alive = true;
    cancel();
    load(null);
    status("");
    if (nextPage.current !== page || failed) {
      nextPage.current = 0;
      play(false);
    }
    if (!ready || !expanded || failed) return;
    async function read() {
      let text = "";
      if (pdf) {
        const content = await (await pdf.getPage(page)).getTextContent();
        text = content.items
          .map((t) => (t.str || "") + (t.hasEOL ? "\n" : " "))
          .join("");
      } else text = scroller.current.querySelector("article")?.innerText || "";
      if (!alive) return;
      const lines = sections(text);
      load(lines);
      const auto = nextPage.current === page;
      nextPage.current = 0;
      const [savedPage, savedLine] = setting(key, "").split(":").map(Number);
      const box = scroller.current;
      const fraction =
        box.scrollTop / Math.max(1, box.scrollHeight - box.clientHeight);
      const visibleLine = Math.max(
        0,
        Math.min(lines.length - 1, Math.floor(fraction * lines.length)),
      );
      const pos = auto
        ? 0
        : savedPage === page && lines[savedLine]
          ? savedLine
          : visibleLine;
      focus(pos);
      if (!lines.length) {
        play(false);
        status("本页没有可朗读的文字，请翻到正文。");
      } else if (auto) speak(0, lines);
    }
    read().catch(() => {
      if (alive) {
        play(false);
        status("本页文字提取失败，请翻页重试。");
      }
    });
    return () => {
      alive = false;
      cancel();
    };
  }, [page, ready, expanded, failed, pdf]);
  function change(opts) {
    if (opts.rate) {
      speed(opts.rate);
      save("speed", opts.rate);
    }
    if ("voice" in opts) {
      select(opts.voice);
      save("voice", opts.voice);
    }
    if (active.current) speak(line, parts, opts);
  }
  if (!expanded)
    return (
      <button
        className="bk-listen"
        aria-label="听书"
        onClick={() => expand(true)}
      >
        <HeadphonesIcon size={17} />
        听书
      </button>
    );
  return (
    <section className="bk-speech" aria-label="听书控制">
      <div>
        <b>
          <HeadphonesIcon size={17} />
          听书
        </b>
        <select
          aria-label="朗读声音"
          value={voice}
          onChange={(e) => change({ voice: e.target.value })}
        >
          <option value="">系统语音 · 自动</option>
          {voices.map((v, i) => (
            <option key={i} value={v.voiceURI}>
              {v.name} · {v.lang}
            </option>
          ))}
        </select>
        <select
          aria-label="朗读速度"
          value={rate}
          onChange={(e) => change({ rate: Number(e.target.value) })}
        >
          {[0.75, 1, 1.25, 1.5, 1.75, 2].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <button
          aria-label="关闭听书"
          onClick={() => {
            pause();
            expand(false);
          }}
        >
          <CloseIcon size={20} />
        </button>
      </div>
      {!engine || !window.SpeechSynthesisUtterance ? (
        <p>当前浏览器没有系统朗读功能，请使用 Safari 或支持语音的浏览器。</p>
      ) : (
        <>
          <p>
            {message ||
              parts?.[line] ||
              (failed ? "页面未就绪" : "正在提取文字…")}
          </p>
          {parts?.length > 1 && (
            <input
              type="range"
              aria-label="本页朗读进度"
              min={1}
              max={parts.length}
              value={line + 1}
              onPointerDown={() => {
                if (playing) pause();
              }}
              onChange={(e) => move(Number(e.target.value) - 1)}
            />
          )}
          <div className="bk-transport">
            <button
              aria-label="上一句"
              disabled={!parts || line <= 0}
              onClick={() => move(line - 1)}
            >
              <ChevronLeftIcon size={21} />
            </button>
            <button
              aria-label={playing ? "暂停朗读" : "播放朗读"}
              className="bk-say"
              disabled={!playing && !parts?.length}
              onClick={() => (playing ? pause() : speak(line))}
            >
              {playing ? <PauseIcon size={17} /> : <PlayIcon size={17} />}
              {playing ? "暂停" : "播放"}
            </button>
            <button
              aria-label="下一句"
              disabled={!parts || line + 1 >= parts.length}
              onClick={() => move(line + 1)}
            >
              <ChevronRightIcon size={21} />
            </button>
            <output>
              {parts?.length ? line + 1 + " / " + parts.length : "—"}
            </output>
          </div>
        </>
      )}
    </section>
  );
}
