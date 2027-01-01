// panels/todo/TaskInspector.tsx — 右侧 Inspector（W9-B）：任务详情表单（标题/备注/截止/优先级/项目/标签/提醒/
// 重复 RRULE 编辑器/关联会话与笔记）+ checklist（即时保存）+「交给 AI 执行」表单与最近运行结果。
// 草稿为组件本地受控状态，按 `task.id@task.updatedAt` 派生（不用 passive effect 延迟同步，避免首帧旧值）。

import { useState, type ReactNode } from "react";
import type { PanelNavigate } from "../types";
import {
  aiDraftFromTask,
  buildAiInput,
  buildTaskPatch,
  draftFromTask,
  formatDateTime,
  isCompleted,
  priorityLabelKey,
  statusLabelKey,
  type AiDraft,
  type TaskDraft,
} from "./logic";
import { RruleEditor } from "./RruleEditor";
import type { Task } from "./types";
import type { TodoController } from "./useTodo";
import css from "./todo.module.css";

export interface TaskInspectorProps {
  c: TodoController;
  navigate: PanelNavigate;
}

interface Feedback {
  stamp: string;
  errorKey: string | null;
  infoKey: string | null;
}

export function TaskInspector({ c, navigate }: TaskInspectorProps): ReactNode {
  const { t } = c;
  const task = c.selectedTask;
  const stamp = task === null ? "" : `${task.id}@${task.updatedAt}`;

  // 草稿按任务 id 归属：同一任务内的未保存编辑在 checklist 勾选等即时操作后仍保留；
  // 保存成功 / 切到别的任务时丢弃（重新由服务端 task 派生）。
  const [draftState, setDraftState] = useState<{ taskId: string; draft: TaskDraft } | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [saving, setSaving] = useState(false);
  const [newChk, setNewChk] = useState("");

  if (task === null) {
    return (
      <aside className={css.inspector} data-testid="todo-inspector" data-empty="true">
        <div className={css.inspectorEmpty} data-testid="todo-inspector-empty">
          {t("panels.todo.inspector.empty")}
        </div>
      </aside>
    );
  }

  const draft: TaskDraft =
    draftState !== null && draftState.taskId === task.id ? draftState.draft : draftFromTask(task);
  const fb = feedback !== null && feedback.stamp === stamp ? feedback : null;
  const rrulePreviewAnchor = task.dueAt;

  const updateDraft = (patch: Partial<TaskDraft>): void => {
    setDraftState({ taskId: task.id, draft: { ...draft, ...patch } });
    setFeedback(null);
  };

  const onSave = (): void => {
    const built = buildTaskPatch(task, draft);
    if (!built.ok) {
      setFeedback({ stamp, errorKey: built.errorKey ?? "panels.todo.err.generic", infoKey: null });
      return;
    }
    const patch = built.patch;
    if (patch === null) {
      setFeedback({ stamp, errorKey: null, infoKey: "panels.todo.inspector.noChanges" });
      return;
    }
    setFeedback(null);
    setSaving(true);
    void (async () => {
      const ok = await c.saveTask(task.id, patch);
      if (ok) setDraftState(null);
      setSaving(false);
    })();
  };

  const addChecklist = (): void => {
    const text = newChk.trim();
    if (text === "") return;
    c.addChecklistItem(task, text);
    setNewChk("");
  };

  const linkSession = draft.linkSession.trim();
  const linkNote = draft.linkNote.trim();

  return (
    <aside className={css.inspector} data-testid="todo-inspector" data-task-id={task.id}>
      <div className={css.inspectorHeader}>
        <span className={css.statusBadge} data-status={task.status}>
          {t(statusLabelKey(task.status))}
        </span>
        <div className={css.inspectorActions}>
          <button
            type="button"
            className={css.button}
            data-testid="todo-toggle-complete"
            onClick={() => {
              c.toggleComplete(task);
            }}
          >
            {isCompleted(task)
              ? t("panels.todo.inspector.reopen")
              : t("panels.todo.inspector.complete")}
          </button>
          <button
            type="button"
            className={css.buttonDanger}
            data-testid="todo-delete"
            onClick={() => {
              c.deleteTask(task);
            }}
          >
            {t("panels.todo.inspector.delete")}
          </button>
        </div>
      </div>

      <div className={css.inspectorBody}>
        <label className={css.field}>
          <span className={css.label}>{t("panels.todo.field.title")}</span>
          <input
            className={css.input}
            type="text"
            data-testid="edit-title"
            value={draft.title}
            onChange={(e) => {
              updateDraft({ title: e.target.value });
            }}
          />
        </label>

        <div className={css.fieldRow}>
          <label className={css.field}>
            <span className={css.label}>{t("panels.todo.field.due")}</span>
            <input
              className={css.input}
              type="datetime-local"
              data-testid="edit-due"
              value={draft.dueLocal}
              onChange={(e) => {
                updateDraft({ dueLocal: e.target.value });
              }}
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("panels.todo.field.priority")}</span>
            <select
              className={css.select}
              data-testid="edit-priority"
              value={String(draft.priority)}
              onChange={(e) => {
                updateDraft({ priority: Number(e.target.value) });
              }}
            >
              {[0, 1, 2, 3].map((p) => (
                <option key={p} value={String(p)}>
                  {t(priorityLabelKey(p))}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className={css.fieldRow}>
          <label className={css.field}>
            <span className={css.label}>{t("panels.todo.field.project")}</span>
            <select
              className={css.select}
              data-testid="edit-project"
              value={draft.projectId}
              onChange={(e) => {
                updateDraft({ projectId: e.target.value });
              }}
            >
              <option value="">{t("panels.todo.field.projectNone")}</option>
              {c.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("panels.todo.field.remind")}</span>
            <input
              className={css.input}
              type="number"
              min={0}
              max={100000}
              placeholder={t("panels.todo.field.remindPlaceholder")}
              data-testid="edit-remind"
              value={draft.remind}
              onChange={(e) => {
                updateDraft({ remind: e.target.value });
              }}
            />
          </label>
        </div>

        <label className={css.field}>
          <span className={css.label}>{t("panels.todo.field.tags")}</span>
          <input
            className={css.input}
            type="text"
            placeholder={t("panels.todo.field.tagsPlaceholder")}
            data-testid="edit-tags"
            value={draft.tags}
            onChange={(e) => {
              updateDraft({ tags: e.target.value });
            }}
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panels.todo.field.notes")}</span>
          <textarea
            className={css.textarea}
            rows={4}
            placeholder={t("panels.todo.field.notesPlaceholder")}
            data-testid="edit-notes"
            value={draft.notesMd}
            onChange={(e) => {
              updateDraft({ notesMd: e.target.value });
            }}
          />
        </label>

        <section className={css.section} aria-label={t("panels.todo.rrule.title")}>
          <h4 className={css.sectionTitle}>{t("panels.todo.rrule.title")}</h4>
          <RruleEditor
            t={t}
            form={draft.rruleForm}
            onChange={(next) => {
              updateDraft({ rruleForm: next });
            }}
            dueAt={rrulePreviewAnchor}
          />
          {task.rrule !== null ? (
            <p className={css.hint} data-testid="edit-rrule-saved">
              {t("panels.todo.rrule.saved", { rule: task.rrule })}
            </p>
          ) : null}
        </section>

        <section className={css.section} aria-label={t("panels.todo.links.title")}>
          <h4 className={css.sectionTitle}>{t("panels.todo.links.title")}</h4>
          <div className={css.fieldRow}>
            <label className={css.field}>
              <span className={css.label}>{t("panels.todo.links.session")}</span>
              <input
                className={css.input}
                type="text"
                placeholder={t("panels.todo.links.sessionPlaceholder")}
                data-testid="edit-link-session"
                value={draft.linkSession}
                onChange={(e) => {
                  updateDraft({ linkSession: e.target.value });
                }}
              />
            </label>
            <label className={css.field}>
              <span className={css.label}>{t("panels.todo.links.note")}</span>
              <input
                className={css.input}
                type="text"
                placeholder={t("panels.todo.links.notePlaceholder")}
                data-testid="edit-link-note"
                value={draft.linkNote}
                onChange={(e) => {
                  updateDraft({ linkNote: e.target.value });
                }}
              />
            </label>
          </div>
          <div className={css.inlineActions}>
            <button
              type="button"
              className={css.button}
              data-testid="todo-open-session"
              disabled={linkSession === ""}
              onClick={() => {
                navigate(`#/chat?conv=${encodeURIComponent(linkSession)}`);
              }}
            >
              {t("panels.todo.links.openSession")}
            </button>
            <button
              type="button"
              className={css.button}
              data-testid="todo-open-note"
              disabled={linkNote === ""}
              onClick={() => {
                navigate(`#/notes?id=${encodeURIComponent(linkNote)}`);
              }}
            >
              {t("panels.todo.links.openNote")}
            </button>
          </div>
        </section>

        {fb !== null && fb.errorKey !== null ? (
          <p className={css.errorText} role="alert" data-testid="edit-error">
            {t(fb.errorKey)}
          </p>
        ) : null}
        {fb !== null && fb.infoKey !== null ? (
          <p className={css.infoText} role="status" data-testid="edit-info">
            {t(fb.infoKey)}
          </p>
        ) : null}
        <div className={css.inlineActions}>
          <button
            type="button"
            className={css.buttonPrimary}
            data-testid="todo-save"
            disabled={saving}
            onClick={onSave}
          >
            {saving ? t("panels.todo.inspector.saving") : t("panels.todo.inspector.save")}
          </button>
        </div>

        <section className={css.section} aria-label={t("panels.todo.checklist.title")}>
          <h4 className={css.sectionTitle}>
            {t("panels.todo.checklist.title", {
              done: task.checklist.filter((i) => i.done).length,
              total: task.checklist.length,
            })}
          </h4>
          {task.checklist.length === 0 ? (
            <p className={css.hint} data-testid="checklist-empty">
              {t("panels.todo.checklist.empty")}
            </p>
          ) : (
            <ul className={css.checklist}>
              {task.checklist.map((item) => (
                <li
                  key={item.id}
                  className={css.checklistItem}
                  data-done={item.done ? "true" : "false"}
                >
                  <input
                    type="checkbox"
                    className={css.checkbox}
                    data-testid={`chk-toggle-${item.id}`}
                    checked={item.done}
                    aria-label={item.text}
                    onChange={() => {
                      c.toggleChecklistItem(task, item.id);
                    }}
                  />
                  <span className={css.checklistText} data-testid={`chk-text-${item.id}`}>
                    {item.text}
                  </span>
                  <button
                    type="button"
                    className={css.iconButton}
                    data-testid={`chk-remove-${item.id}`}
                    aria-label={t("panels.todo.checklist.remove")}
                    onClick={() => {
                      c.removeChecklistItem(task, item.id);
                    }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className={css.inlineActions}>
            <input
              className={css.input}
              type="text"
              placeholder={t("panels.todo.checklist.placeholder")}
              data-testid="chk-new-input"
              value={newChk}
              onChange={(e) => {
                setNewChk(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addChecklist();
                }
              }}
            />
            <button
              type="button"
              className={css.button}
              data-testid="chk-add"
              onClick={addChecklist}
            >
              {t("panels.todo.checklist.add")}
            </button>
          </div>
        </section>

        <AiSection c={c} task={task} navigate={navigate} />
      </div>
    </aside>
  );
}

interface AiSectionProps {
  c: TodoController;
  task: Task;
  navigate: PanelNavigate;
}

function AiSection({ c, task, navigate }: AiSectionProps): ReactNode {
  const { t } = c;
  const [aiDraftState, setAiDraftState] = useState<{ forId: string; draft: AiDraft } | null>(null);
  const aiDraft: AiDraft =
    aiDraftState !== null && aiDraftState.forId === task.id
      ? aiDraftState.draft
      : aiDraftFromTask(task);
  const ai = task.ai;
  const updateAi = (patch: Partial<AiDraft>): void => {
    setAiDraftState({ forId: task.id, draft: { ...aiDraft, ...patch } });
  };

  const onSaveAi = (): void => {
    void (async () => {
      const ok = await c.saveAi(task.id, buildAiInput(aiDraft));
      if (ok) setAiDraftState(null);
    })();
  };

  const runsData =
    c.aiState.data !== null && c.aiState.data.task.id === task.id ? c.aiState.data : null;
  const runs = runsData === null ? [] : [...runsData.runs].reverse();

  return (
    <section
      className={css.section}
      aria-label={t("panels.todo.ai.title")}
      data-testid="ai-section"
    >
      <h4 className={css.sectionTitle}>{t("panels.todo.ai.title")}</h4>
      <p className={css.hint}>{t("panels.todo.ai.hint")}</p>
      <label className={css.field}>
        <span className={css.label}>{t("panels.todo.ai.instruction")}</span>
        <textarea
          className={css.textarea}
          rows={3}
          placeholder={t("panels.todo.ai.instructionPlaceholder")}
          data-testid="ai-instruction"
          value={aiDraft.instruction}
          onChange={(e) => {
            updateAi({ instruction: e.target.value });
          }}
        />
      </label>
      <div className={css.fieldRow}>
        <label className={css.field}>
          <span className={css.label}>{t("panels.todo.ai.delivery")}</span>
          <select
            className={css.select}
            data-testid="ai-delivery"
            value={aiDraft.delivery}
            onChange={(e) => {
              updateAi({ delivery: e.target.value as AiDraft["delivery"] });
            }}
          >
            <option value="new_once">{t("panels.todo.ai.delivery.newOnce")}</option>
            <option value="new">{t("panels.todo.ai.delivery.new")}</option>
            <option value="session">{t("panels.todo.ai.delivery.session")}</option>
          </select>
        </label>
        {aiDraft.delivery === "session" ? (
          <label className={css.field}>
            <span className={css.label}>{t("panels.todo.ai.session")}</span>
            <input
              className={css.input}
              type="text"
              placeholder={t("panels.todo.ai.sessionPlaceholder")}
              data-testid="ai-session"
              value={aiDraft.sessionId}
              onChange={(e) => {
                updateAi({ sessionId: e.target.value });
              }}
            />
          </label>
        ) : null}
      </div>
      <div className={css.inlineActions}>
        <button type="button" className={css.button} data-testid="ai-save" onClick={onSaveAi}>
          {t("panels.todo.ai.save")}
        </button>
        <button
          type="button"
          className={css.buttonPrimary}
          data-testid="ai-run"
          disabled={ai === null || c.aiBusy}
          onClick={() => {
            c.runAiNow(task.id);
          }}
        >
          {c.aiBusy ? t("panels.todo.ai.running") : t("panels.todo.ai.runNow")}
        </button>
        <button
          type="button"
          className={css.button}
          data-testid="ai-arm"
          disabled={ai === null}
          onClick={() => {
            c.armAi(task.id);
          }}
        >
          {t("panels.todo.ai.arm")}
        </button>
        {ai !== null ? (
          <button
            type="button"
            className={css.button}
            data-testid="ai-clear"
            onClick={() => {
              c.clearAi(task.id);
            }}
          >
            {t("panels.todo.ai.clear")}
          </button>
        ) : null}
      </div>

      {ai === null ? (
        <p className={css.hint} data-testid="ai-none">
          {t("panels.todo.ai.noAi")}
        </p>
      ) : (
        <div className={css.aiStatus} data-testid="ai-status">
          <span className={css.hint} data-testid="ai-schedule">
            {ai.scheduleId !== null
              ? t("panels.todo.ai.armed", { id: ai.scheduleId })
              : t("panels.todo.ai.notArmed")}
          </span>
          {ai.lastRunAt !== null ? (
            <span className={css.hint} data-testid="ai-last-run-at">
              {t("panels.todo.ai.lastRunAt", { at: formatDateTime(ai.lastRunAt) })}
            </span>
          ) : null}
          {ai.lastError !== null ? (
            <p className={css.errorText} role="alert" data-testid="ai-last-error">
              {t("panels.todo.ai.lastError", { error: ai.lastError })}
            </p>
          ) : null}
        </div>
      )}

      {c.aiLastRun !== null ? (
        <div
          className={c.aiLastRun.ok ? css.aiLastRunOk : css.aiLastRunBad}
          role="status"
          data-testid="ai-last-run"
          data-ok={c.aiLastRun.ok ? "true" : "false"}
        >
          <span>
            {c.aiLastRun.ok
              ? t("panels.todo.ai.lastRunOk", { at: formatDateTime(c.aiLastRun.at) })
              : t("panels.todo.ai.lastRunFailed", {
                  at: formatDateTime(c.aiLastRun.at),
                  code: c.aiLastRun.code ?? c.aiLastRun.error ?? "",
                })}
          </span>
          {c.aiLastRun.conversationId !== null ? (
            <button
              type="button"
              className={css.linkButton}
              data-testid="ai-open-conversation"
              onClick={() => {
                navigate(`#/chat?conv=${encodeURIComponent(c.aiLastRun?.conversationId ?? "")}`);
              }}
            >
              {t("panels.todo.ai.openConversation")}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className={css.aiRuns} data-testid="ai-runs">
        <h5 className={css.subTitle}>{t("panels.todo.ai.recentRuns")}</h5>
        {ai === null ? (
          <p className={css.hint}>{t("panels.todo.ai.noRuns")}</p>
        ) : c.aiState.state === "loading" ? (
          <p className={css.hint} data-testid="ai-runs-loading">
            {t("panels.todo.ai.runsLoading")}
          </p>
        ) : c.aiState.state === "error" ? (
          <p className={css.errorText} role="alert" data-testid="ai-runs-error">
            {t("panels.todo.ai.runsError", {
              code: c.aiState.error?.code ?? "",
              message: c.aiState.error?.message ?? "",
            })}
          </p>
        ) : runsData !== null ? (
          <>
            {runsData.schedule !== null ? (
              <p className={css.hint} data-testid="ai-schedule-state">
                {t("panels.todo.ai.scheduleState", {
                  status: runsData.schedule.status,
                  next: runsData.nextAt !== null ? formatDateTime(runsData.nextAt) : "—",
                })}
              </p>
            ) : null}
            {runs.length === 0 ? (
              <p className={css.hint} data-testid="ai-no-runs">
                {t("panels.todo.ai.noRuns")}
              </p>
            ) : (
              <ul className={css.runList}>
                {runs.map((run) => (
                  <li
                    key={`${run.at}-${run.scheduleId ?? ""}-${run.code ?? ""}`}
                    className={css.runItem}
                    data-ok={run.ok ? "true" : "false"}
                    data-testid="ai-run-item"
                  >
                    <span className={css.runBadge} data-ok={run.ok ? "true" : "false"}>
                      {run.ok ? t("panels.todo.ai.runOk") : t("panels.todo.ai.runFailedShort")}
                    </span>
                    <span className={css.hint}>{formatDateTime(run.at)}</span>
                    {!run.ok && run.code !== null ? (
                      <code className={css.errorCode}>{run.code}</code>
                    ) : null}
                    {run.conversationId !== null ? (
                      <button
                        type="button"
                        className={css.linkButton}
                        data-testid="ai-run-open-conversation"
                        onClick={() => {
                          navigate(`#/chat?conv=${encodeURIComponent(run.conversationId ?? "")}`);
                        }}
                      >
                        {t("panels.todo.ai.openConversation")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}
