// components/ui/ConfirmDialog.tsx — 原生弹窗替代（Tauri WebView2 禁用 window.confirm/prompt/alert）
//
// 背景：Tauri 2 的 WebView2 默认禁用原生弹窗——confirm() 恒 false、prompt() 恒 null、
// alert() 是 no-op，导致依赖原生弹窗的功能（删除确认/软重置/[ask]/导入等）全部静默失效。
// 这里提供 Promise 式的确认/输入弹层：askConfirm / askPrompt，宿主组件挂载于 AppShell。
//
// 视觉对齐 tokens.css：底色 bg-surface、文字 text-ink、遮罩 bg-scrim，
// 深色主题下不再依赖旧 HSL 变量。对外 API（askConfirm/askPrompt/ConfirmDialogHost）不变。

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { useEscapeClose } from "@/hooks/useEscapeClose";

type DialogState =
  | { mode: "confirm"; message: string; resolve: (v: boolean) => void }
  | { mode: "prompt"; message: string; defaultValue: string; resolve: (v: string | null) => void };

let pending: DialogState | null = null;
const listeners = new Set<() => void>();

function setPending(s: DialogState | null) {
  pending = s;
  listeners.forEach((l) => l());
}

/** 确认框：resolve(true) = 确认，resolve(false) = 取消 */
export function askConfirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    setPending({ mode: "confirm", message, resolve });
  });
}

/** 输入框：resolve(输入值)，取消返回 null（对齐 window.prompt 语义） */
export function askPrompt(message: string, defaultValue = ""): Promise<string | null> {
  return new Promise((resolve) => {
    setPending({ mode: "prompt", message, defaultValue, resolve });
  });
}

/** 宿主组件：常驻挂载（AppShell），有 pending 请求时渲染弹层 */
export function ConfirmDialogHost() {
  const t = useT();
  const [, force] = useState(0);
  const [value, setValue] = useState("");

  useEffect(() => {
    const l = () => {
      force((n) => n + 1);
      setValue(pending?.mode === "prompt" ? pending.defaultValue : "");
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  const st = pending;

  // Escape 取消(与遮罩点击一致:confirm→false, prompt→null)。
  // T-102:走统一的 Escape 层级栈,确认框只在最上层时消费 Esc,
  // 不会顺带关掉下面的设置弹窗。
  useEscapeClose(
    st
      ? () => {
          const r = st.resolve;
          setPending(null);
          r((st.mode === "confirm" ? false : null) as never);
        }
      : undefined
  );

  if (!st) return null;

  const close = (v: boolean | string | null) => {
    const r = st.resolve;
    setPending(null);
    r(v as never);
  };

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-scrim"
      onClick={() => close(st.mode === "confirm" ? false : null)}
    >
      <div
        data-testid="ui-confirm-dialog"
        className="w-[380px] max-w-[90vw] rounded-[var(--radius-lg)] border border-line bg-surface p-sp-4 shadow-[var(--shadow-pop)]"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-sp-3 whitespace-pre-wrap break-words text-fs-13 leading-lh-body text-ink">
          {st.message}
        </p>
        {st.mode === "prompt" && (
          <input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") close(value);
            }}
            className="mb-sp-3 w-full rounded-[var(--radius-sm)] border border-line bg-canvas px-sp-2 py-sp-1 text-fs-13 text-ink focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
        )}
        <div className="flex justify-end gap-sp-2">
          <button
            type="button"
            onClick={() => close(st.mode === "confirm" ? false : null)}
            className="rounded-[var(--radius-sm)] border border-line px-sp-3 py-sp-1 text-fs-12 text-ink-dim transition-colors hover:bg-surface-2 hover:text-ink"
          >
            {t("settings.cancel")}
          </button>
          <button
            type="button"
            onClick={() => close(st.mode === "confirm" ? true : value)}
            className="rounded-[var(--radius-sm)] bg-blue-500 px-sp-3 py-sp-1 text-fs-12 text-on-accent transition-colors hover:bg-blue-600"
          >
            {t("dialog.ok")}
          </button>
        </div>
      </div>
    </div>
  );
}
