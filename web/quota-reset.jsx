import React, { useEffect, useRef, useState } from "react";
import { Button, Modal } from "animal-island-ui";

export default function QuotaReset({
  account,
  configured,
  refreshVersion,
  api,
  notify,
  onUpdated,
}) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const active = useRef(false),
    serial = useRef(0),
    alive = useRef(true),
    requestID = useRef("");
  const supported = configured && account.platform === "openai";
  async function refresh() {
    const seq = ++serial.current;
    setLoading(true);
    try {
      const d = await api(`quota/${account.id}`);
      if (!alive.current || seq !== serial.current) return;
      setDetail(d);
      const updates = {};
      for (const k of [
        "fiveHourRemaining",
        "fiveHourResetAt",
        "sevenDayRemaining",
        "sevenDayResetAt",
        "resetCount",
        "resetState",
      ]) {
        if (Object.hasOwn(d, k)) updates[k] = d[k];
      }
      if (d.fetchedAt)
        updates.usageUpdatedAt = new Date(d.fetchedAt * 1000).toISOString();
      onUpdated(updates);
    } catch (e) {
      if (alive.current && seq === serial.current)
        setDetail((d) => ({
          ...d,
          availableResets: null,
          readError: e.message,
        }));
    } finally {
      if (alive.current && seq === serial.current) setLoading(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    if (supported) refresh();
    return () => {
      alive.current = false;
      serial.current++;
    };
  }, [account.id, supported, refreshVersion]);
  const state = detail?.resetState ?? account.resetState;
  const blocked = state === "pending" || state === "uncertain";
  const available = detail?.availableResets;
  const allowed =
    supported && !loading && !resetting && !blocked && available > 0;
  async function reset() {
    if (active.current || !allowed) return;
    active.current = true;
    setResetting(true);
    serial.current++;
    try {
      const result = await api(`quota/${account.id}/reset`, {
        method: "POST",
        body: { requestId: requestID.current },
      });
      if (!alive.current) return;
      setConfirm(false);
      if (result.status === "succeeded") {
        setDetail((d) => ({
          ...d,
          ...result,
          availableResets: result.availableResets ?? null,
        }));
        onUpdated({
          resetCount: result.resetCount,
          resetState: result.resetState,
        });
        notify(result.warning || "额度已重置，成功次数已记录");
      } else {
        setDetail((d) => ({
          ...d,
          resetState: result.resetState,
          resetCount: result.resetCount,
        }));
        notify(
          result.status === "failed"
            ? "本次重置未成功，次数未增加"
            : "重置结果待确认，请核对 Sub2API，勿重复消耗次数",
        );
      }
      await refresh();
    } catch (e) {
      if (!alive.current) return;
      setConfirm(false);
      notify(e.message);
      await refresh();
    } finally {
      active.current = false;
      if (alive.current) setResetting(false);
    }
  }
  return (
    <div className="quota-reset-panel">
      <div className="quota-reset-stats">
        <div className="quota-reset-available">
          <span>可用 Reset</span>
          <strong>
            {loading
              ? "查询中…"
              : available == null
                ? "未获取"
                : `${available} 次`}
          </strong>
        </div>
        <div className="quota-reset-count">
          <span>栖站已成功重置</span>
          <strong>{detail?.resetCount ?? account.resetCount ?? 0} 次</strong>
        </div>
      </div>
      <div className="quota-reset-actions">
        <Button
          type="primary"
          disabled={!allowed}
          loading={resetting}
          onClick={() => {
            requestID.current = crypto.randomUUID();
            setConfirm(true);
          }}
        >
          Reset 额度
        </Button>
        {supported && (
          <Button type="text" disabled={loading || resetting} onClick={refresh}>
            查询次数
          </Button>
        )}
      </div>
      <p className="quota-reset-help muted" role="status">
        {!supported
          ? "此账号尚未接入额度 Reset。"
          : blocked
            ? state === "pending"
              ? "重置正在进行，请稍后查询。"
              : "上次结果待确认，已暂停重复重置；请在 Sub2API 核对。"
            : detail?.readError ||
              (available === 0
                ? "当前没有可用的 Reset credit。"
                : "每次重置消耗 1 次 Reset credit；累计次数从栖站接入后开始记录。")}
      </p>
      <Modal
        variant="game"
        open={confirm}
        typewriter={false}
        title="重置这个账号的额度？"
        maskClosable={!resetting}
        onClose={() => {
          if (!resetting) setConfirm(false);
        }}
        footer={
          <>
            <Button disabled={resetting} onClick={() => setConfirm(false)}>
              取消
            </Button>
            <Button
              type="primary"
              disabled={!allowed}
              loading={resetting}
              onClick={reset}
            >
              确认消耗 1 次并重置
            </Button>
          </>
        }
      >
        <p>账号：{account.name}</p>
        <p>
          当前可用 {available ?? "—"} 次。确认后会调用 Sub2API 的额度
          Reset，消耗 1 次 Reset credit。具体恢复窗口以上游返回为准。
        </p>
      </Modal>
    </div>
  );
}
