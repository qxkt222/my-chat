// components/ui/Toast.tsx — Toast notification system（规范 5.10：右下堆叠，左侧 3px 色条）
//
// 视觉走 tokens.css：底色从写死的 bg-white 改为 bg-surface，文字用 text-ink，
// 深色主题下不再出现「白底白字/白底刺眼」。三种语义色也从十六进制改为
// var(--success/--danger/--blue-500)，与组件库其余部分同源。

import { useState, useEffect, useCallback } from "react";
import { X } from "lucide-react";

interface ToastMessage {
  id: string;
  type: "success" | "error" | "info";
  message: string;
}

let toastListeners: ((toast: ToastMessage) => void)[] = [];
let toastId = 0;

export function showToast(type: ToastMessage["type"], message: string) {
  const toast: ToastMessage = { id: String(++toastId), type, message };
  toastListeners.forEach((fn) => fn(toast));
}

// 左侧色条的颜色取自 token，深色下随主题一起变亮
const BAR_COLORS: Record<ToastMessage["type"], string> = {
  success: "var(--success)",
  error: "var(--danger)",
  info: "var(--blue-500)",
};

export function ToastContainer() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = useCallback((toast: ToastMessage) => {
    setToasts((prev) => [...prev, toast]);
    // 自动消失（6s）
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== toast.id)), 6000);
  }, []);

  useEffect(() => {
    toastListeners.push(addToast);
    return () => {
      toastListeners = toastListeners.filter((l) => l !== addToast);
    };
  }, [addToast]);

  const remove = (id: string) => setToasts((prev) => prev.filter((t) => t.id !== id));

  return (
    <div className="fixed bottom-sp-5 right-sp-3 z-[100] flex flex-col items-end gap-sp-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          data-testid="ui-toast"
          className="relative flex max-w-[350px] animate-fade-in items-center gap-sp-2 overflow-hidden rounded-[var(--radius-md)] border border-line bg-surface py-sp-2 pl-sp-4 pr-sp-3 text-fs-12 text-ink shadow-[var(--shadow-pop)]"
        >
          {/* 左侧 3px 色条 */}
          <span
            aria-hidden="true"
            className="absolute bottom-0 left-0 top-0 w-[3px]"
            style={{ background: BAR_COLORS[t.type] }}
          />
          <span className="flex-1">{t.message}</span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => remove(t.id)}
            className="shrink-0 rounded-[var(--radius-xs)] p-0.5 text-ink-mute transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
