// panels/todo/TaskListView.tsx — 中栏任务列表（W9-B）：按时间分组（已逾期/今天/明天/未来 7 天/以后/无日期），
// 行内 checkbox + 标题 + 截止徽标 + 重复徽标 + 优先级 + 项目 + 标签 + AI/checklist 徽标。点行选中 → Inspector。
// W9-fix P2-2：分组标题与任务行拍平成单一行序列交 `@/ui/kit` VirtualList 虚拟化（1000+ 任务只渲染可见窗口）。

import { useMemo, type ReactNode } from "react";
import clsx from "clsx";
import { VirtualList } from "@/ui/kit";
import {
  describeRRule,
  dueBadge,
  dueGroupLabelKey,
  groupTasksByDue,
  isCompleted,
  matchesView,
  priorityLabelKey,
  type DueGroupId,
  type TodoT,
} from "./logic";
import type { Task } from "./types";
import type { TodoController } from "./useTodo";
import css from "./todo.module.css";

/** 列表虚拟化的单行：分组标题行或任务行（分组在拍平时保持既有顺序与 data-testid）。 */
export type TaskListRow =
  | { kind: "header"; groupId: DueGroupId; label: string; count: number }
  | { kind: "task"; task: Task };

const ROW_HEIGHT = 64;

export interface TaskListViewProps {
  c: TodoController;
}

export function TaskListView({ c }: TaskListViewProps): ReactNode {
  const { t } = c;
  const now = new Date();
  const visible = c.tasks.filter((task) => matchesView(task, c.view, now));
  const groups = groupTasksByDue(visible, now);
  const projectNameOf = (id: string | null): string =>
    id === null ? "" : (c.projects.find((p) => p.id === id)?.name ?? "");
  const rows = useMemo<TaskListRow[]>(() => {
    const out: TaskListRow[] = [];
    for (const group of groups) {
      out.push({
        kind: "header",
        groupId: group.id,
        label: t(dueGroupLabelKey(group.id)),
        count: group.tasks.length,
      });
      for (const task of group.tasks) out.push({ kind: "task", task });
    }
    return out;
  }, [groups, t]);

  if (visible.length === 0) {
    return (
      <div className={css.emptyBox} data-testid="todo-empty">
        <p className={css.emptyTitle}>{t("panels.todo.empty.title")}</p>
        <p className={css.hint}>{t("panels.todo.empty.hint")}</p>
      </div>
    );
  }

  return (
    <VirtualList
      items={rows}
      itemKey={(row) => (row.kind === "header" ? `group:${row.groupId}` : row.task.id)}
      estimateHeight={ROW_HEIGHT}
      height="100%"
      className={clsx(css.taskList)}
      testId="task-list"
      ariaLabel={t("panels.todo.tab.todo")}
      renderItem={(row) =>
        row.kind === "header" ? (
          <h3 className={css.groupTitle} data-testid={`group-${row.groupId}`}>
            <span>{row.label}</span>
            <span className={css.groupCount} data-testid={`group-count-${row.groupId}`}>
              {row.count}
            </span>
          </h3>
        ) : (
          <TaskRow
            c={c}
            task={row.task}
            now={now}
            projectName={projectNameOf(row.task.projectId)}
          />
        )
      }
    />
  );
}

interface TaskRowProps {
  c: TodoController;
  task: Task;
  now: Date;
  projectName: string;
}

function TaskRow({ c, task, now, projectName }: TaskRowProps): ReactNode {
  const t: TodoT = c.t;
  const done = isCompleted(task);
  const selected = c.selectedId === task.id;
  const badge = dueBadge(task.dueAt, now, t);
  const rule = describeRRule(task.rrule, t);
  const doneCount = task.checklist.filter((item) => item.done).length;
  return (
    <div
      className={css.taskRow}
      data-testid={`task-row-${task.id}`}
      data-selected={selected ? "true" : "false"}
      data-done={done ? "true" : "false"}
      data-priority={task.priority}
    >
      <input
        type="checkbox"
        className={css.checkbox}
        data-testid={`task-checkbox-${task.id}`}
        checked={done}
        aria-label={task.title}
        onChange={() => {
          c.toggleComplete(task);
        }}
      />
      <button
        type="button"
        className={css.taskMain}
        data-testid={`task-open-${task.id}`}
        onClick={() => {
          c.select(task.id);
        }}
      >
        <span className={css.taskTitle}>{task.title}</span>
        <span className={css.taskMeta}>
          {badge.text !== "" ? (
            <span
              className={css.dueBadge}
              data-tone={badge.tone}
              data-testid={`task-due-${task.id}`}
            >
              {badge.text}
            </span>
          ) : null}
          {rule !== "" ? (
            <span className={css.ruleBadge} data-testid={`task-rule-${task.id}`}>
              {rule}
            </span>
          ) : null}
          {task.priority > 0 ? (
            <span
              className={css.priorityBadge}
              data-priority={task.priority}
              data-testid={`task-priority-${task.id}`}
            >
              {t(priorityLabelKey(task.priority))}
            </span>
          ) : null}
          {projectName !== "" ? <span className={css.projectBadge}>{projectName}</span> : null}
          {task.tags.map((tag) => (
            <span key={tag} className={css.tagBadge}>
              #{tag}
            </span>
          ))}
          {task.checklist.length > 0 ? (
            <span className={css.checklistBadge} data-testid={`task-checklist-${task.id}`}>
              {t("panels.todo.row.checklist", { done: doneCount, total: task.checklist.length })}
            </span>
          ) : null}
          {task.ai !== null ? (
            <span className={css.aiBadge} data-testid={`task-ai-${task.id}`}>
              {t("panels.todo.row.aiBadge")}
            </span>
          ) : null}
        </span>
      </button>
    </div>
  );
}
