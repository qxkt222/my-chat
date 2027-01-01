// panels/todo/TodoPanel.tsx — 待办面板根组件（W9-B；PanelModule.default）。
// 两个 tab：「待办」（快速添加 + 左智能列表/项目/标签 + 中任务列表或月历 + 右 Inspector）与
// 「自动化」（ workflows：列表 / 纵向步骤画布 / 运行历史 / 立即运行）。三态 + 错误码 UI + 内核未就绪占位。

import { useEffect, useState, type ReactNode } from "react";
import type { PanelProps } from "../types";
import { AutomationTab } from "./AutomationTab";
import { CalendarView } from "./CalendarView";
import { QuickAdd } from "./QuickAdd";
import { TaskInspector } from "./TaskInspector";
import { TaskListView } from "./TaskListView";
import { TodoSidebar } from "./TodoSidebar";
import { describeTodoError, smartListLabelKey } from "./logic";
import { useTodo, type TodoController } from "./useTodo";
import css from "./todo.module.css";

type TabId = "todo" | "automation";

function tabFromParams(params: URLSearchParams): TabId {
  return params.get("tab") === "automation" ? "automation" : "todo";
}

function viewTitle(c: TodoController): string {
  const { t } = c;
  const view = c.view;
  if (view.kind === "smart") return t(smartListLabelKey(view.list));
  if (view.kind === "project") {
    const projectId = view.projectId;
    const project = c.projects.find((p) => p.id === projectId);
    return project !== undefined ? project.name : t("panels.todo.view.unknownProject");
  }
  return `#${view.tag}`;
}

function ActionError({ c }: { c: TodoController }): ReactNode {
  const desc = describeTodoError(c.t, c.actionError);
  return (
    <div className={css.errorBar} role="alert" data-testid="todo-action-error">
      <span className={css.errorTitle}>{desc.title}</span>
      {desc.code !== "" ? (
        <code className={css.errorCode} data-testid="todo-action-error-code">
          {desc.code}
        </code>
      ) : null}
      {desc.detail !== "" ? <span className={css.errorDetail}>{desc.detail}</span> : null}
      <button
        type="button"
        className={css.iconButton}
        data-testid="todo-action-error-dismiss"
        aria-label={c.t("panels.todo.actionError.dismiss")}
        onClick={c.clearActionError}
      >
        ×
      </button>
    </div>
  );
}

export function TodoPanel(props: PanelProps): ReactNode {
  const c = useTodo(props);
  const { t } = c;
  const [tab, setTab] = useState<TabId>(() => tabFromParams(props.params));

  // 查询参数变化（#/todo?tab=automation 深链）→ 切 tab；只用 PanelProps.events，不碰壳内部。
  useEffect(() => {
    const off = props.events.on("params", (next) => {
      setTab(tabFromParams(next));
    });
    return off;
  }, [props.events]);

  return (
    <section
      className={css.root}
      data-testid="panel-todo"
      data-panel-id="todo"
      data-kernel-state={c.kernelState}
      data-tab={tab}
    >
      <header className={css.header}>
        <div className={css.headerTitles}>
          <h1 className={css.title}>{t("panels.todo.title")}</h1>
          <span className={css.subtitle}>{t("panels.todo.subtitle")}</span>
        </div>
        <div className={css.tabs} role="tablist" aria-label={t("panels.todo.tabsLabel")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "todo"}
            className={css.tab}
            data-active={tab === "todo" ? "true" : "false"}
            data-testid="todo-tab-todo"
            onClick={() => {
              setTab("todo");
            }}
          >
            {t("panels.todo.tab.todo")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "automation"}
            className={css.tab}
            data-active={tab === "automation" ? "true" : "false"}
            data-testid="todo-tab-automation"
            onClick={() => {
              setTab("automation");
            }}
          >
            {t("panels.todo.tab.automation")}
          </button>
        </div>
        {c.kernelState === "degraded" ? (
          <span className={css.warnChip} data-testid="todo-kernel-degraded" role="status">
            {t("panels.todo.kernel.degraded")}
          </span>
        ) : null}
      </header>

      {!c.kernelUsable ? (
        <div className={css.stateBox} data-testid="todo-degraded" role="status">
          <h2 className={css.stateTitle}>
            {c.kernelState === "down"
              ? t("panels.todo.kernel.down")
              : t("panels.todo.kernel.connecting")}
          </h2>
          <p className={css.hint}>{t("panels.todo.kernel.retryHint")}</p>
          <button
            type="button"
            className={css.button}
            data-testid="todo-retry-kernel"
            onClick={c.retryBoot}
          >
            {t("panels.todo.kernel.retry")}
          </button>
        </div>
      ) : tab === "automation" ? (
        <AutomationTab
          kernel={props.kernel}
          kernelUsable={c.kernelUsable}
          t={t}
          navigate={props.navigate}
        />
      ) : c.boot.state === "loading" ? (
        <div className={css.stateBox} data-testid="todo-loading" role="status" aria-busy="true">
          <p className={css.hint}>{t("panels.todo.boot.loading")}</p>
        </div>
      ) : c.boot.state === "error" ? (
        <div className={css.stateBox} data-testid="todo-boot-error" role="alert">
          <h2 className={css.stateTitle}>{t("panels.todo.err.loadFailed")}</h2>
          {c.boot.error !== null && c.boot.error.code !== "" ? (
            <code className={css.errorCode} data-testid="todo-boot-error-code">
              {c.boot.error.code}
            </code>
          ) : null}
          {c.boot.error !== null && c.boot.error.message !== "" ? (
            <p className={css.errorDetail}>{c.boot.error.message}</p>
          ) : null}
          <button
            type="button"
            className={css.button}
            data-testid="todo-boot-retry"
            onClick={c.retryBoot}
          >
            {t("panels.todo.boot.retry")}
          </button>
        </div>
      ) : (
        <div className={css.main}>
          <QuickAdd c={c} />
          {c.actionError !== null ? <ActionError c={c} /> : null}
          {c.notice !== null ? (
            <div className={css.notice} role="status" data-testid="todo-notice">
              {c.notice}
            </div>
          ) : null}
          <div className={css.body}>
            <TodoSidebar c={c} />
            <main className={css.center}>
              <div className={css.centerBar}>
                <h2 className={css.viewTitle} data-testid="todo-view-title">
                  {viewTitle(c)}
                </h2>
                <div
                  className={css.modeToggle}
                  role="group"
                  aria-label={t("panels.todo.mode.label")}
                >
                  <button
                    type="button"
                    className={css.modeButton}
                    data-active={c.displayMode === "list" ? "true" : "false"}
                    aria-pressed={c.displayMode === "list"}
                    data-testid="mode-list"
                    onClick={() => {
                      c.setDisplayMode("list");
                    }}
                  >
                    {t("panels.todo.mode.list")}
                  </button>
                  <button
                    type="button"
                    className={css.modeButton}
                    data-active={c.displayMode === "calendar" ? "true" : "false"}
                    aria-pressed={c.displayMode === "calendar"}
                    data-testid="mode-calendar"
                    onClick={() => {
                      c.setDisplayMode("calendar");
                    }}
                  >
                    {t("panels.todo.mode.calendar")}
                  </button>
                </div>
                <button
                  type="button"
                  className={css.button}
                  data-testid="todo-refresh"
                  onClick={c.refresh}
                >
                  {t("panels.todo.refresh")}
                </button>
              </div>
              {c.displayMode === "calendar" ? <CalendarView c={c} /> : <TaskListView c={c} />}
            </main>
            <TaskInspector c={c} navigate={props.navigate} />
          </div>
        </div>
      )}
    </section>
  );
}

export default TodoPanel;
