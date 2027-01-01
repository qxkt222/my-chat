// panels/team/TaskBoard.tsx — 任务板：只读投影 + 任务动作（claim/complete/release/reopen/edit/reassign/delete/create）。
//
// 事实（vendored dsh-agent-team / dsh-tool-agent-team 实测）：DSH 的 `agentTeams` 服务只把
// `setEnabled` 暴露为 Remote 方法；任务板写入（createTask/updateTask）只对 Agent 工具
// `team_task_create` / `team_task_update` 开放。因此面板的「任务流转」= 把带工具名 + JSON 参数的
// 指令经 session/prompt 发给根代理（root），由根代理调用 team_task_* 工具执行；读路径走
// teams/getTaskboard（kernel-teams 对 agentTeams.listTasks 的投影）。
import { useState, type ReactNode } from "react";
import { Button, Input, Tag, type TagTone } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import type { PanelNavigate } from "../types";
import * as logic from "./logic";
import { ErrorNotice } from "./ErrorNotice";
import type { TeamT } from "./i18n";
import type { TaskAction, Taskboard, TeamTask } from "./types";
import css from "./team.module.css";

export interface TaskBoardProps {
  t: TeamT;
  navigate: PanelNavigate;
  board: Taskboard | null;
  /** board.available && board.enabled && 根会话已绑定。 */
  canSend: boolean;
  busy: boolean;
  onSend: (instruction: string) => Promise<{ ok: boolean; error?: unknown }>;
}

function statusTone(status: string): TagTone {
  if (status === "completed") return "success";
  if (status === "in_progress") return "info";
  if (status === "pending") return "warning";
  if (status === "deleted") return "danger";
  return "neutral";
}

export function TaskBoard({
  t,
  navigate,
  board,
  canSend,
  busy,
  onSend,
}: TaskBoardProps): ReactNode {
  const [createOpen, setCreateOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [blockedBy, setBlockedBy] = useState("");
  const [writeScopes, setWriteScopes] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    taskId: string;
    kind: "edit" | "reassign";
    text: string;
  } | null>(null);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [sendError, setSendError] = useState<unknown>(null);

  const disabled = !canSend || busy || localBusy;
  const tasks = board?.tasks ?? [];

  const send = async (instruction: string): Promise<boolean> => {
    if (disabled) return false;
    setLocalBusy(true);
    setSendError(null);
    const res = await onSend(instruction);
    setLocalBusy(false);
    if (res.ok) {
      setSent(instruction);
      return true;
    }
    setSendError(res.error ?? new Error("send failed"));
    return false;
  };

  const handleAction = (action: TaskAction, task: TeamTask): void => {
    if (action === "edit") {
      setPendingError(null);
      setPending({ taskId: task.id, kind: "edit", text: task.subject });
      return;
    }
    if (action === "reassign") {
      setPendingError(null);
      setPending({ taskId: task.id, kind: "reassign", text: "" });
      return;
    }
    void send(logic.buildTaskInstruction(action, task));
  };

  const handlePendingConfirm = (task: TeamTask): void => {
    if (pending === null) return;
    const text = pending.text.trim();
    if (text === "") {
      setPendingError(
        pending.kind === "edit" ? "panel.team.task.createRequired" : "panel.team.task.ownerRequired"
      );
      return;
    }
    setPendingError(null);
    const extra = pending.kind === "edit" ? { subject: text } : { owner: text };
    const instruction = logic.buildTaskInstruction(pending.kind, task, extra);
    void send(instruction).then((ok) => {
      if (ok) setPending(null);
    });
  };

  const handleCreate = (): void => {
    if (disabled) return;
    if (subject.trim() === "" || description.trim() === "") {
      setCreateError("panel.team.task.createRequired");
      return;
    }
    setCreateError(null);
    const instruction = logic.buildTaskInstruction("create", null, {
      subject: subject.trim(),
      description: description.trim(),
      blockedBy: logic.splitList(blockedBy),
      writeScopes: logic.splitList(writeScopes),
    });
    void send(instruction).then((ok) => {
      if (ok) {
        setSubject("");
        setDescription("");
        setBlockedBy("");
        setWriteScopes("");
        setCreateOpen(false);
      }
    });
  };

  return (
    <section className={css.card} data-testid="team-task-board">
      <div className={css.toolbar}>
        <h4 className={css.sectionTitle}>
          {t("panel.team.runtime.board")}
          {board !== null ? ` · ${t("panel.team.runtime.boardTasks", { n: board.taskCount })}` : ""}
        </h4>
        <Button
          variant="outline"
          size="sm"
          data-testid="team-task-create-toggle"
          onClick={() => {
            setCreateOpen((v) => !v);
            setCreateError(null);
          }}
        >
          {t("panel.team.task.action.create")}
        </Button>
      </div>
      <p className={css.hint} data-testid="team-task-official-tools">
        {t("panel.team.task.officialTools")}
      </p>
      {!canSend && (
        <p className={css.hint} data-testid="team-task-disabled-hint">
          {t("panel.team.task.actionsDisabled")}
        </p>
      )}
      {sent !== null && (
        <div className={css.notice} data-kind="ok" role="status" data-testid="team-task-sent">
          <div className={css.noticeMain}>
            <strong className={css.noticeTitle}>{t("panel.team.task.sent")}</strong>
            <span className={css.hint}>{t("panel.team.task.sentPreview")}</span>
            <code className={css.code} data-testid="team-task-sent-instruction">
              {sent}
            </code>
          </div>
        </div>
      )}
      {sendError !== null && (
        <ErrorNotice error={sendError} t={t} navigate={navigate} testId="team-task-send-error" />
      )}
      {createOpen && (
        <div className={css.createForm} data-testid="team-task-create-form">
          <label className={css.field}>
            <span className={css.label}>{t("panel.team.task.createSubject")}</span>
            <Input
              data-testid="team-task-create-subject"
              placeholder={t("panel.team.task.createSubjectPlaceholder")}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("panel.team.task.createDescription")}</span>
            <textarea
              className={css.textarea}
              data-testid="team-task-create-description"
              rows={2}
              placeholder={t("panel.team.task.createDescriptionPlaceholder")}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <div className={css.formGrid}>
            <label className={css.field}>
              <span className={css.label}>{t("panel.team.task.blockedByPlaceholder")}</span>
              <Input
                data-testid="team-task-create-blocked-by"
                placeholder={t("panel.team.task.blockedByPlaceholder")}
                value={blockedBy}
                onChange={(e) => setBlockedBy(e.target.value)}
              />
            </label>
            <label className={css.field}>
              <span className={css.label}>{t("panel.team.task.writeScopesPlaceholder")}</span>
              <Input
                data-testid="team-task-create-write-scopes"
                placeholder={t("panel.team.task.writeScopesPlaceholder")}
                value={writeScopes}
                onChange={(e) => setWriteScopes(e.target.value)}
              />
            </label>
          </div>
          {createError !== null && (
            <p className={css.formError} role="alert" data-testid="team-task-create-error">
              {t(createError)}
            </p>
          )}
          <div className={css.formActions}>
            <Button
              variant="primary"
              size="sm"
              disabled={disabled}
              data-testid="team-task-create-submit"
              onClick={handleCreate}
            >
              {t("panel.team.task.action.createSend")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="team-task-create-cancel"
              onClick={() => {
                setCreateOpen(false);
                setCreateError(null);
              }}
            >
              {t("panel.team.cancel")}
            </Button>
          </div>
        </div>
      )}
      {tasks.length === 0 ? (
        <EmptyState
          title={t("panel.team.task.empty")}
          description={t("panel.team.task.emptyHint")}
          testId="team-task-empty"
        />
      ) : (
        <ul className={css.taskList} data-testid="team-task-list">
          {tasks.map((task) => {
            const owner = task.ownerName ?? task.owner ?? task.ownerId;
            const actions = logic.taskActionsFor(task);
            const editing = pending !== null && pending.taskId === task.id;
            return (
              <li key={task.id} className={css.taskCard} data-testid={`team-task-${task.id}`}>
                <div className={css.taskHead}>
                  <span className={css.rowTitle}>{task.subject || task.id}</span>
                  <Tag tone={statusTone(task.status)}>{t(logic.taskStatusKey(task.status))}</Tag>
                  <span className={css.rowSub}>
                    {t("panel.team.task.revision", { n: task.revision })}
                  </span>
                  <span className={css.rowSub} data-testid={`team-task-ready-${task.id}`}>
                    {task.ready ? t("panel.team.task.ready") : t("panel.team.task.blocked")}
                  </span>
                  <span className={css.rowSub} data-testid={`team-task-owner-${task.id}`}>
                    {owner !== null
                      ? t("panel.team.task.owner", { owner })
                      : t("panel.team.task.unowned")}
                  </span>
                  <span className={css.rowSub}>{task.id}</span>
                </div>
                {task.description !== "" && (
                  <p className={css.taskDesc} data-testid={`team-task-desc-${task.id}`}>
                    {task.description}
                  </p>
                )}
                {task.blockedBy.length > 0 && (
                  <span className={css.rowSub}>
                    {t("panel.team.task.blockedBy", { ids: task.blockedBy.join(", ") })}
                  </span>
                )}
                {task.writeScopes.length > 0 && (
                  <span className={css.rowSub}>
                    {t("panel.team.task.writeScopes", { scopes: task.writeScopes.join(", ") })}
                  </span>
                )}
                {task.writeScopeWarnings.length > 0 && (
                  <span className={css.warning}>
                    {t("panel.team.task.warnings", {
                      warnings: task.writeScopeWarnings.join("; "),
                    })}
                  </span>
                )}
                <div className={css.rowActions}>
                  {actions.map((action) => (
                    <Button
                      key={action}
                      variant={action === "claim" || action === "complete" ? "primary" : "outline"}
                      size="sm"
                      disabled={disabled}
                      data-testid={`task-action-${task.id}-${action}`}
                      onClick={() => handleAction(action, task)}
                    >
                      {t(`panel.team.task.action.${action}`)}
                    </Button>
                  ))}
                </div>
                {editing && pending !== null && (
                  <div className={css.pendingForm} data-testid={`task-pending-${task.id}`}>
                    <label className={css.field}>
                      <span className={css.label}>
                        {pending.kind === "edit"
                          ? t("panel.team.task.editSubject")
                          : t("panel.team.task.reassignOwner")}
                      </span>
                      <Input
                        data-testid={`task-pending-input-${task.id}`}
                        placeholder={
                          pending.kind === "edit"
                            ? task.subject
                            : t("panel.team.task.reassignOwnerPlaceholder")
                        }
                        value={pending.text}
                        onChange={(e) =>
                          setPending((prev) =>
                            prev === null ? prev : { ...prev, text: e.target.value }
                          )
                        }
                      />
                    </label>
                    {pendingError !== null && (
                      <p
                        className={css.formError}
                        role="alert"
                        data-testid={`task-pending-error-${task.id}`}
                      >
                        {t(pendingError)}
                      </p>
                    )}
                    <div className={css.formActions}>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={disabled}
                        data-testid={`task-pending-confirm-${task.id}`}
                        onClick={() => handlePendingConfirm(task)}
                      >
                        {pending.kind === "edit"
                          ? t("panel.team.task.submit")
                          : t("panel.team.task.action.reassignSend")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`task-pending-cancel-${task.id}`}
                        onClick={() => {
                          setPending(null);
                          setPendingError(null);
                        }}
                      >
                        {t("panel.team.cancel")}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
