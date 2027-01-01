// panels/todo/TodoSidebar.tsx — 左栏（W9-B）：智能列表（收件箱/今天/即将到来/逾期/已完成）+ 项目 + 标签。

import { useState, type ReactNode } from "react";
import {
  SMART_LISTS,
  projectCounts,
  smartCounts,
  smartListLabelKey,
  tagCounts,
  viewEquals,
  type SmartList,
  type TodoView,
} from "./logic";
import type { TodoController } from "./useTodo";
import css from "./todo.module.css";

export interface TodoSidebarProps {
  c: TodoController;
}

export function TodoSidebar({ c }: TodoSidebarProps): ReactNode {
  const { t } = c;
  const now = new Date();
  const counts = smartCounts(c.tasks, now);
  const projects = projectCounts(c.tasks, c.projects);
  const tags = tagCounts(c.tasks);
  const [newProject, setNewProject] = useState("");

  const submitProject = (): void => {
    const name = newProject.trim();
    if (name === "") return;
    void (async () => {
      const ok = await c.createProject(name);
      if (ok) setNewProject("");
    })();
  };

  const smartView = (list: SmartList): TodoView => ({ kind: "smart", list });

  return (
    <nav
      className={css.sidebar}
      data-testid="todo-sidebar"
      aria-label={t("panels.todo.sidebar.label")}
    >
      <div className={css.sidebarSection}>
        <h3 className={css.sidebarTitle}>{t("panels.todo.sidebar.smart")}</h3>
        <ul className={css.navList}>
          {SMART_LISTS.map((list) => {
            const view = smartView(list);
            const active = viewEquals(c.view, view);
            return (
              <li key={list}>
                <button
                  type="button"
                  className={css.navItem}
                  data-active={active ? "true" : "false"}
                  aria-current={active ? "true" : undefined}
                  data-testid={`smart-${list}`}
                  onClick={() => {
                    c.setView(view);
                  }}
                >
                  <span className={css.navLabel}>{t(smartListLabelKey(list))}</span>
                  <span className={css.navCount} data-testid={`smart-count-${list}`}>
                    {counts[list]}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <div className={css.sidebarSection}>
        <h3 className={css.sidebarTitle}>{t("panels.todo.sidebar.projects")}</h3>
        {projects.length === 0 ? (
          <p className={css.hint} data-testid="projects-empty">
            {t("panels.todo.sidebar.projectsEmpty")}
          </p>
        ) : (
          <ul className={css.navList}>
            {projects.map(({ project, count }) => {
              const view: TodoView = { kind: "project", projectId: project.id };
              const active = viewEquals(c.view, view);
              return (
                <li key={project.id} className={css.navRow}>
                  <button
                    type="button"
                    className={css.navItem}
                    data-active={active ? "true" : "false"}
                    aria-current={active ? "true" : undefined}
                    data-testid={`project-${project.id}`}
                    onClick={() => {
                      c.setView(view);
                    }}
                  >
                    <span className={css.navLabel}>{project.name}</span>
                    <span className={css.navCount} data-testid={`project-count-${project.id}`}>
                      {count}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={css.iconButton}
                    data-testid={`project-delete-${project.id}`}
                    aria-label={t("panels.todo.project.deleteNamed", { name: project.name })}
                    title={t("panels.todo.project.delete")}
                    onClick={() => {
                      c.deleteProject(project.id);
                    }}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className={css.inlineActions}>
          <input
            className={css.input}
            type="text"
            placeholder={t("panels.todo.project.namePlaceholder")}
            aria-label={t("panels.todo.project.namePlaceholder")}
            data-testid="project-new-input"
            value={newProject}
            onChange={(e) => {
              setNewProject(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitProject();
              }
            }}
          />
          <button
            type="button"
            className={css.button}
            data-testid="project-new-add"
            onClick={submitProject}
          >
            {t("panels.todo.project.add")}
          </button>
        </div>
      </div>

      <div className={css.sidebarSection}>
        <h3 className={css.sidebarTitle}>{t("panels.todo.sidebar.tags")}</h3>
        {tags.length === 0 ? (
          <p className={css.hint} data-testid="tags-empty">
            {t("panels.todo.sidebar.tagsEmpty")}
          </p>
        ) : (
          <div className={css.tagCloud}>
            {tags.map(({ tag, count }) => {
              const view: TodoView = { kind: "tag", tag };
              const active = viewEquals(c.view, view);
              return (
                <button
                  key={tag}
                  type="button"
                  className={css.tagChip}
                  data-active={active ? "true" : "false"}
                  aria-pressed={active}
                  data-testid={`tag-${tag}`}
                  onClick={() => {
                    c.setView(view);
                  }}
                >
                  #{tag}
                  <span className={css.tagCount}>{count}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </nav>
  );
}
