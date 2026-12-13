import React, { useEffect, useRef, useState } from "react";
import { Button } from "animal-island-ui";
import { readAPIResponse } from "./api-response.js";
import "./claude-files.css";
const size = (bytes) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1048576
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / 1048576).toFixed(1)} MiB`;
export default function ClaudeFiles({
  api,
  projects,
  initialProject,
  onClose,
}) {
  const [project, setProject] = useState(
      initialProject || projects[0]?.id || "",
    ),
    [path, setPath] = useState(""),
    [data, setData] = useState(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(false),
    [version, setVersion] = useState(0),
    [offset, setOffset] = useState(0),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const downloadController = useRef(null),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      downloadController.current?.abort();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    if (!project) return;
    setLoading(true);
    setError("");
    api(
      `claude/projects/${project}/files?path=${encodeURIComponent(path)}&offset=${offset}`,
      { signal: controller.signal },
    )
      .then((value) => {
        if (!controller.signal.aborted)
          setData((old) => ({
            ...value,
            entries: offset
              ? [...(old?.entries || []), ...value.entries]
              : value.entries,
          }));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [api, project, path, offset, version]);
  function navigate(nextProject, nextPath) {
    downloadController.current?.abort();
    setBusy(false);
    setNotice("");
    setData(null);
    setOffset(0);
    setProject(nextProject);
    setPath(nextPath);
  }
  function save(url, filename, native = false) {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    if (native) {
      link.target = "_blank";
      link.rel = "noopener";
    }
    document.body.append(link);
    link.click();
    link.remove();
  }
  async function download(filename, fullPath, archive, bytes = 0) {
    if (downloadController.current) return;
    setError("");
    setNotice("");
    setBusy(true);
    const controller = new AbortController();
    downloadController.current = controller;
    const url = `/portal-api/claude/projects/${project}/${archive ? "archive" : "download"}?path=${encodeURIComponent(fullPath)}`;
    try {
      const response = await fetch(url, {
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (!response.ok) {
        await readAPIResponse(response, () =>
          window.dispatchEvent(new Event("portal-session-expired")),
        );
        throw new Error("下载失败，请刷新后重试");
      }
      const length = Number(response.headers.get("Content-Length"));
      if (
        !response.headers
          .get("Content-Disposition")
          ?.startsWith("attachment") ||
        response.headers.get("Content-Type") !== "application/octet-stream"
      )
        throw new Error("下载响应无效，请重新登录后重试");
      // Keep large artifacts out of the iPhone page's memory. The browser then
      // owns the transfer; it retains session authentication and attachment headers.
      if (length > 32 * 1048576 || bytes > 32 * 1048576) {
        await response.body?.cancel();
        if (!controller.signal.aborted) save(url, filename, true);
      } else {
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const object = URL.createObjectURL(blob);
        save(object, filename);
        setTimeout(() => URL.revokeObjectURL(object), 60000);
      }
      if (alive.current && !controller.signal.aborted)
        setNotice("已交给浏览器下载，可在下载列表或“文件”中查看。");
    } catch (e) {
      if (alive.current && !controller.signal.aborted) setError(e.message);
    } finally {
      if (downloadController.current === controller)
        downloadController.current = null;
      if (alive.current) setBusy(false);
    }
  }
  const currentName = projects.find((p) => p.id === project)?.name || "项目";
  return (
    <section className="claude-files" aria-label="项目文件">
      <div className="claude-files-heading">
        <h2>项目文件</h2>
        <Button size="small" onClick={onClose}>
          收起文件
        </Button>
      </div>
      <div className="claude-files-actions">
        <label>
          项目{" "}
          <select
            aria-label="文件所属项目"
            value={project}
            onChange={(e) => navigate(e.target.value, "")}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <Button
          size="small"
          disabled={loading || busy || !project}
          onClick={() => {
            setOffset(0);
            setVersion((v) => v + 1);
          }}
        >
          刷新文件
        </Button>
        <Button
          size="small"
          disabled={!project || loading || busy || !!error || !data}
          onClick={() =>
            download(
              (path.split("/").at(-1) || currentName) + ".zip",
              path,
              true,
            )
          }
        >
          下载当前目录 ZIP
        </Button>
        {busy && (
          <Button
            size="small"
            onClick={() => downloadController.current?.abort()}
          >
            取消下载
          </Button>
        )}
      </div>
      <div className="claude-files-path">
        <Button
          size="small"
          disabled={!path || loading}
          onClick={() =>
            navigate(project, path.split("/").slice(0, -1).join("/"))
          }
        >
          上一级
        </Button>
        <span>
          {currentName} / {path || "项目根目录"}
        </span>
      </div>
      <p className="muted">
        这里显示项目目录中的产出；项目内的会话共享这些文件。完成生成后可点“刷新文件”。隐藏文件、依赖缓存和符号链接不包含在下载中。
      </p>
      {error && (
        <p className="claude-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">正在读取文件…</p>}
      <div className="claude-files-list">
        {(data?.entries || []).map((item) => (
          <div className="claude-file" key={item.name}>
            <div className="claude-file-info">
              {item.directory ? (
                <button
                  className="claude-file-folder"
                  onClick={() =>
                    navigate(
                      project,
                      [path, item.name].filter(Boolean).join("/"),
                    )
                  }
                >
                  ▸ {item.name}
                </button>
              ) : (
                <strong>{item.name}</strong>
              )}
              <small>
                {item.directory ? "目录" : size(item.size)} ·{" "}
                {new Date(item.modified).toLocaleString()}
              </small>
            </div>
            <Button
              size="small"
              disabled={busy}
              aria-label={`下载 ${item.name}`}
              onClick={() =>
                download(
                  item.name + (item.directory ? ".zip" : ""),
                  [path, item.name].filter(Boolean).join("/"),
                  item.directory,
                  item.size,
                )
              }
            >
              {item.directory ? "下载 ZIP" : "下载"}
            </Button>
          </div>
        ))}
        {data && !loading && !data.entries.length && (
          <p className="muted">
            此目录暂时没有可下载的文件。可以让 Claude 将产出保存到当前项目目录。
          </p>
        )}
      </div>
      {data?.more && (
        <Button
          size="small"
          disabled={loading}
          onClick={() => setOffset(data.entries.length)}
        >
          加载更多文件
        </Button>
      )}
      <p className="muted claude-files-limits">
        单文件最多 512 MiB；ZIP 原始内容最多 128 MiB、2000
        个条目。下载不会结束当前终端。
      </p>
    </section>
  );
}
