import React, { useEffect, useState } from "react";
import { Button, Modal, Select } from "animal-island-ui";
import { MoonIcon, SunIcon } from "naive-icons";

export function usePortalTheme() {
  const read = () =>
    window.portalTheme?.get() || {
      preference: "system",
      resolved: "light",
      saved: false,
    };
  const [state, setState] = useState(read);
  useEffect(() => {
    const change = () => setState(read());
    window.addEventListener("portal-theme-change", change);
    change();
    return () => window.removeEventListener("portal-theme-change", change);
  }, []);
  return state;
}
export default function ThemePicker({ size = "small", className }) {
  const state = usePortalTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size={size}
        className={className}
        aria-label="外观设置"
        icon={
          state.resolved === "dark" ? (
            <MoonIcon size={18} />
          ) : (
            <SunIcon size={18} />
          )
        }
        onClick={() => setOpen(true)}
      >
        外观
      </Button>
      <Modal
        open={open}
        variant="game"
        title="外观设置"
        onClose={() => setOpen(false)}
        footer={<Button onClick={() => setOpen(false)}>完成</Button>}
      >
        <Select
          aria-label="外观模式"
          value={state.preference}
          onChange={(value) => window.portalTheme?.set(value)}
          options={[
            { key: "system", label: "跟随系统" },
            { key: "light", label: "浅色模式" },
            { key: "dark", label: "深色模式" },
          ]}
        />
        <p role="status">
          当前为{state.resolved === "dark" ? "深色" : "浅色"}模式。
          {state.preference === "system"
            ? "随设备外观自动切换，无需刷新。"
            : "可随时改回跟随系统。"}
        </p>
        {!state.saved && <p>浏览器禁止保存，此设置仅本次生效。</p>}
      </Modal>
    </>
  );
}
