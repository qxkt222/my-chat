// panels/todo/QuickAdd.tsx — 顶栏快速添加（W9-B）：标题 + 自然语言日期（「明天 10:00 交报告」），
// 失败/不确定时可用右侧 datetime-local 手选覆盖。

import { useState, type ReactNode } from "react";
import type { TodoController } from "./useTodo";
import css from "./todo.module.css";

export interface QuickAddProps {
  c: TodoController;
}

export function QuickAdd({ c }: QuickAddProps): ReactNode {
  const { t } = c;
  const [text, setText] = useState("");
  const [dateOverride, setDateOverride] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = (): void => {
    if (busy) return;
    setBusy(true);
    void (async () => {
      const ok = await c.quickAdd(text, dateOverride);
      if (ok) {
        setText("");
        setDateOverride("");
      }
      setBusy(false);
    })();
  };

  return (
    <form
      className={css.quickAdd}
      data-testid="todo-quick-add"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        className={css.quickInput}
        type="text"
        placeholder={t("panels.todo.quick.placeholder")}
        aria-label={t("panels.todo.quick.titleLabel")}
        data-testid="todo-quick-input"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      <input
        className={css.quickDate}
        type="datetime-local"
        aria-label={t("panels.todo.quick.dateLabel")}
        data-testid="todo-quick-date"
        value={dateOverride}
        onChange={(e) => {
          setDateOverride(e.target.value);
        }}
      />
      <button
        type="submit"
        className={css.buttonPrimary}
        data-testid="todo-quick-submit"
        disabled={busy}
      >
        {t("panels.todo.quick.add")}
      </button>
      <span className={css.hint}>{t("panels.todo.quick.hint")}</span>
    </form>
  );
}
