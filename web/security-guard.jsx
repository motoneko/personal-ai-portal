import React, { useEffect, useState } from "react";
import { Button, Card, Select, Tag } from "animal-island-ui";
const reason = {
  "origin-check-rejected": "写请求来源校验拒绝",
  "repeated-sensitive-probe": "连续敏感路径扫描",
  "sensitive-path-denied": "敏感路径拒绝",
  "unknown-path-burst": "多路径高频扫描",
  "password-brute-force": "密码暴力尝试",
  "login-global-rate-limit": "登录限流",
};
const scope = {
  web: "网站封禁",
  login: "登录封禁",
  path: "路径拦截",
  alert: "限流告警",
};
const when = (t) => (t ? new Date(t * 1000).toLocaleString() : "—");
export default function SecurityGuard({ api }) {
  const [days, setDays] = useState("7"),
    [data, setData] = useState(null),
    [rows, setRows] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(null),
    [review, setReview] = useState("false_positive");
  async function load(before = 0) {
    setBusy(true);
    try {
      const d = await api(`security/guard?days=${days}&before=${before}`);
      setData(d);
      setRows((old) => (before ? [...old, ...d.records] : d.records));
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let alive = true;
    setBusy(true);
    api(`security/guard?days=${days}`)
      .then((d) => {
        if (alive) {
          setData(d);
          setRows(d.records);
          setError("");
        }
      })
      .catch((e) => {
        if (alive) setError(e.message);
      })
      .finally(() => {
        if (alive) setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [days, api]);
  async function submit() {
    setBusy(true);
    try {
      await api("security/guard/review", {
        method: "POST",
        body: { id: confirm.id, review },
      });
      setConfirm(null);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function download() {
    setBusy(true);
    try {
      let result = await api(`security/guard?days=${days}`);
      const all = [...result.records];
      let next = result.next;
      while (next) {
        const more = await api(`security/guard?days=${days}&before=${next}`);
        all.push(...more.records);
        next = more.next;
      }
      const blob = new Blob(
        [
          JSON.stringify(
            {
              ...result,
              records: all,
              next: 0,
              definition:
                "未申诉按用户约定视为非误封；误封率=误封事件/策略事件，不等于检测准确率",
            },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `qizhan-security-${days}days-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const s = data?.summary;
  return (
    <Card className="security-guard">
      <div className="section-heading">
        <div>
          <h2>防护与误封复核</h2>
          <p className="muted">
            按新加坡日历日统计。未操作记为未申诉，按约定视为非误封。
          </p>
        </div>
        <div className="button-row">
          <Select
            aria-label="防护统计范围"
            value={days}
            onChange={setDays}
            options={[
              { key: "7", label: "最近 7 天" },
              { key: "30", label: "最近 30 天" },
              { key: "90", label: "最近 90 天" },
              { key: "365", label: "最近一年" },
            ]}
          />
          <Button loading={busy} onClick={() => load()}>
            刷新防护
          </Button>
          <Button disabled={busy || !data} onClick={download}>
            导出周报数据
          </Button>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {s && (
        <>
          <div className="security-stats">
            {[
              ["拦截请求", s.blocked],
              ["封禁事件", s.bans],
              ["策略事件", s.incidents],
              ["来源 IP", s.ips],
              ["误封次数", s.falseBans || 0],
              ["仅路径 / 告警误报", s.falsePositives - (s.falseBans || 0)],
              ["未申诉事件", s.unappealed],
            ].map(([k, v]) => (
              <div key={k}>
                <strong>{v}</strong>
                <span>{k}</span>
              </div>
            ))}
          </div>
          <p className="muted">
            误封比例{" "}
            {s.bans ? (((s.falseBans || 0) / s.bans) * 100).toFixed(1) : "0.0"}
            %（误封次数 ÷ 封禁事件）。全部策略误报比例{" "}
            {s.incidents
              ? ((s.falsePositives / s.incidents) * 100).toFixed(1)
              : "0.0"}
            %（误封 / 误报事件 ÷ 策略事件）。入口同步：
            {when(data.state.syncedAt)}；解析异常累计{" "}
            {data.state.parseErrors || 0} 条。开始统计：
            {when(data.state.enabledAt)}。Cloudflare
            在到达服务器前拦下的请求不在此范围。
          </p>
        </>
      )}
      <div className="security-table-wrap">
        <table className="security-data-table">
          <thead>
            <tr>
              <th>触发 / 来源</th>
              <th>原因 / 范围</th>
              <th>状态</th>
              <th>处理</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id}>
                <td>
                  {when(v.started)}
                  <br />
                  <strong>{v.ip}</strong>
                  <br />
                  {v.location
                    ? [v.location.country, v.location.city]
                        .filter(Boolean)
                        .join(" / ")
                    : "属地未知"}
                </td>
                <td>
                  {reason[v.reason] || v.reason}
                  <br />
                  {scope[v.scope]}
                  <details>
                    <summary>查看依据</summary>
                    <p>
                      事件 #{v.id} · {v.evidence.threshold}
                    </p>
                    <p>{v.evidence.action}</p>
                    <p>
                      {v.evidence.route} · {v.evidence.method} · HTTP{" "}
                      {v.evidence.status}
                    </p>
                    <p>
                      命中 {v.evidence.count || "—"} 次，不同路径{" "}
                      {v.evidence.distinctPaths || "—"} 条
                    </p>
                    <p>
                      到期 {when(v.expires)}；邮件{" "}
                      {v.mailed ? "已提交 SMTP" : "等待发送"}
                    </p>
                  </details>
                </td>
                <td>
                  <Tag>
                    {v.pending
                      ? "解封处理中"
                      : v.review === "false_positive"
                        ? "已标记误封 / 误报"
                        : v.review === "administrative"
                          ? "管理解封"
                          : v.expires > Date.now() / 1000
                            ? "生效中"
                            : "已到期 · 未申诉"}
                  </Tag>
                </td>
                <td>
                  <Button
                    disabled={busy || v.pending || v.review !== "unappealed"}
                    onClick={() => {
                      setConfirm(v);
                      setReview("false_positive");
                    }}
                  >
                    复核 / 解封
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="muted">此范围内尚无策略事件。</p>}
      {data?.next > 0 && (
        <Button loading={busy} onClick={() => load(data.next)}>
          加载更多事件
        </Button>
      )}
      {confirm && (
        <div
          className="security-record-detail"
          role="region"
          aria-label="解封确认"
        >
          <h3>
            处理事件 #{confirm.id} · {confirm.ip}
          </h3>
          <p>只处理此事件，不会解除后来的其他封禁。到期事件仍可补录误封。</p>
          <Select
            aria-label="解封原因"
            value={review}
            onChange={setReview}
            options={[
              { key: "false_positive", label: "误封 / 误报并解除" },
              { key: "administrative", label: "管理解封（不算误封）" },
            ]}
          />
          <Button loading={busy} onClick={submit}>
            确认处理此事件
          </Button>
          <Button disabled={busy} onClick={() => setConfirm(null)}>
            取消
          </Button>
        </div>
      )}
    </Card>
  );
}
