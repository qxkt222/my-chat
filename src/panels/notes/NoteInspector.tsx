// panels/notes/NoteInspector.tsx — 笔记面板右栏 Inspector：大纲 / 双链（出链+反链）/ 修订历史 / AI 动作。
// AI 动作：续写 / 改写 / 摘要 / 翻译 / 提取待办→todo / 问答；实际生成走 notes/aiAction（辅助模型槽链），
// 写回由父组件走 notes/update(reason:'ai')；错误按 code 呈现（llm-unavailable → 去模型与服务商）。
import { useState, type ReactNode } from "react";
import { Markdown } from "@/ui/kit";
import type { PanelNavigate } from "../types";
import type { NotesT } from "./i18n";
import type { AiActionName, AiResult, AiTodo, NoteDetail, RevisionSummary } from "./types";
import type { OutlineItem } from "./logic";
import { formatRelativeTime } from "./logic";
import { ErrorBanner } from "./ErrorBanner";
import css from "./notes.module.css";

export type AiOutcomeMode = "applied" | "notApplied" | "qa" | "todos" | "empty";

export interface AiExtras {
  instruction?: string;
  question?: string;
  targetLang?: string;
}

export interface NoteInspectorProps {
  t: NotesT;
  detail: NoteDetail | null;
  outline: OutlineItem[];
  onJump: (line: number) => void;
  onOpenNote: (id: string) => void;
  revisions: RevisionSummary[];
  restoringId: string | null;
  onRestore: (revisionId: string) => void;
  aiBusy: AiActionName | null;
  aiError: unknown;
  aiResult: AiResult | null;
  aiOutcome: AiOutcomeMode | null;
  onRunAi: (action: AiActionName, extras: AiExtras) => void;
  onAddTodo: (todo: AiTodo, index: number) => void;
  onAddAllTodos: () => void;
  todoAdded: Record<number, boolean>;
  addingTodos: boolean;
  navigate?: PanelNavigate | undefined;
}

export function NoteInspector(props: NoteInspectorProps): ReactNode {
  const {
    t,
    detail,
    outline,
    onJump,
    onOpenNote,
    revisions,
    restoringId,
    onRestore,
    aiBusy,
    aiError,
    aiResult,
    aiOutcome,
    onRunAi,
    onAddTodo,
    onAddAllTodos,
    todoAdded,
    addingTodos,
    navigate,
  } = props;

  const [instruction, setInstruction] = useState("");
  const [question, setQuestion] = useState("");
  const [targetLang, setTargetLang] = useState("zh-CN");

  const aiDisabled = detail === null || aiBusy !== null;

  const run = (action: AiActionName): void => {
    if (detail === null) return;
    const extras: AiExtras = {};
    if (instruction.trim() !== "" && action !== "qa") extras.instruction = instruction.trim();
    if (action === "qa") extras.question = question.trim();
    if (action === "translate") extras.targetLang = targetLang;
    onRunAi(action, extras);
  };

  const pendingTodos =
    aiResult !== null && aiOutcome === "todos"
      ? aiResult.todos.filter((_, i) => todoAdded[i] !== true).length
      : 0;

  return (
    <aside
      className={css.inspector}
      data-testid="notes-inspector"
      aria-label={t("panel.notes.inspector.label")}
    >
      <section className={css.inspectorSection} aria-label={t("panel.notes.outline.label")}>
        <h3 className={css.inspectorHeading}>{t("panel.notes.outline.label")}</h3>
        {outline.length === 0 ? (
          <p className={css.inspectorEmpty} data-testid="notes-outline-empty">
            {t("panel.notes.outline.empty")}
          </p>
        ) : (
          <nav className={css.outlineList} data-testid="notes-outline">
            {outline.map((h, idx) => (
              <button
                key={`${h.line}-${idx}`}
                type="button"
                className={css.outlineItem}
                style={{ paddingLeft: `calc(var(--mc-gap) * ${0.5 + (h.level - 1) * 1.25})` }}
                data-testid={`notes-outline-${idx}`}
                data-level={h.level}
                aria-label={t("panel.notes.outline.jump", { title: h.text })}
                onClick={() => onJump(h.line)}
              >
                {h.text}
              </button>
            ))}
          </nav>
        )}
      </section>

      <section className={css.inspectorSection} aria-label={t("panel.notes.links.label")}>
        <h3 className={css.inspectorHeading}>{t("panel.notes.links.label")}</h3>
        <h4 className={css.inspectorSubheading}>{t("panel.notes.links.backlinks")}</h4>
        {detail === null || detail.backlinks.length === 0 ? (
          <p className={css.inspectorEmpty} data-testid="notes-backlinks-empty">
            {t("panel.notes.links.backlinkEmpty")}
          </p>
        ) : (
          <ul className={css.linkList} data-testid="notes-backlinks">
            {detail.backlinks.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  className={css.linkItem}
                  data-testid={`notes-backlink-${b.id}`}
                  onClick={() => onOpenNote(b.id)}
                >
                  <span className={css.linkTitle}>{b.title || t("panel.notes.untitled")}</span>
                  {b.excerpt !== "" && <span className={css.linkExcerpt}>{b.excerpt}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        <h4 className={css.inspectorSubheading}>{t("panel.notes.links.outgoing")}</h4>
        {detail === null || detail.links.length === 0 ? (
          <p className={css.inspectorEmpty} data-testid="notes-outlinks-empty">
            {t("panel.notes.links.none")}
          </p>
        ) : (
          <ul className={css.linkList} data-testid="notes-outlinks">
            {detail.links.map((l, idx) => (
              <li key={`${l.target}-${idx}`}>
                {l.id !== null ? (
                  <button
                    type="button"
                    className={css.linkItem}
                    data-testid={`notes-outlink-${idx}`}
                    onClick={() => {
                      if (l.id !== null) onOpenNote(l.id);
                    }}
                  >
                    <span className={css.linkTitle}>{l.title ?? l.target}</span>
                  </button>
                ) : (
                  <span
                    className={css.linkMissing}
                    data-testid={`notes-outlink-${idx}`}
                    data-missing="true"
                  >
                    {l.target} · {t("panel.notes.links.missing")}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={css.inspectorSection} aria-label={t("panel.notes.ai.label")}>
        <h3 className={css.inspectorHeading}>{t("panel.notes.ai.label")}</h3>
        <label className={css.fieldLabel}>
          <span>{t("panel.notes.ai.instructionLabel")}</span>
          <input
            className={css.textInput}
            data-testid="notes-ai-instruction"
            placeholder={t("panel.notes.ai.instructionPlaceholder")}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
        </label>
        <div className={css.aiButtonGrid}>
          <button
            type="button"
            className={css.aiButton}
            data-testid="notes-ai-continue"
            disabled={aiDisabled}
            onClick={() => run("continue")}
          >
            {t("panel.notes.ai.continue")}
          </button>
          <button
            type="button"
            className={css.aiButton}
            data-testid="notes-ai-rewrite"
            disabled={aiDisabled}
            onClick={() => run("rewrite")}
          >
            {t("panel.notes.ai.rewrite")}
          </button>
          <button
            type="button"
            className={css.aiButton}
            data-testid="notes-ai-summarize"
            disabled={aiDisabled}
            onClick={() => run("summarize")}
          >
            {t("panel.notes.ai.summarize")}
          </button>
          <button
            type="button"
            className={css.aiButton}
            data-testid="notes-ai-translate"
            disabled={aiDisabled}
            onClick={() => run("translate")}
          >
            {t("panel.notes.ai.translate")}
          </button>
          <button
            type="button"
            className={css.aiButton}
            data-testid="notes-ai-todos"
            disabled={aiDisabled}
            onClick={() => run("extractTodos")}
          >
            {t("panel.notes.ai.todos")}
          </button>
        </div>
        <label className={css.fieldLabel}>
          <span>{t("panel.notes.ai.targetLang")}</span>
          <select
            className={css.selectInput}
            data-testid="notes-ai-target-lang"
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value)}
          >
            <option value="zh-CN">{t("panel.notes.lang.zh")}</option>
            <option value="en">{t("panel.notes.lang.en")}</option>
          </select>
        </label>
        <label className={css.fieldLabel}>
          <span>{t("panel.notes.ai.questionLabel")}</span>
          <input
            className={css.textInput}
            data-testid="notes-ai-question"
            placeholder={t("panel.notes.ai.questionPlaceholder")}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>
        <button
          type="button"
          className={css.aiButton}
          data-testid="notes-ai-qa"
          disabled={aiDisabled}
          onClick={() => run("qa")}
        >
          {t("panel.notes.ai.qa")}
        </button>
        {aiBusy !== null && (
          <p className={css.aiBusy} role="status" data-testid="notes-ai-busy">
            {t("panel.notes.ai.busy")}
          </p>
        )}
        {aiError !== null && aiError !== undefined && (
          <ErrorBanner error={aiError} t={t} navigate={navigate} testId="notes-ai-error" />
        )}
        {aiResult !== null && aiOutcome !== null && (
          <div className={css.aiResult} data-testid="notes-ai-result" data-outcome={aiOutcome}>
            {aiOutcome === "applied" && (
              <>
                <p className={css.aiResultTitle} data-testid="notes-ai-applied">
                  {t("panel.notes.ai.result.applied", { revision: aiResult.revisionId ?? "" })}
                </p>
                <Markdown>{aiResult.text}</Markdown>
              </>
            )}
            {aiOutcome === "notApplied" && (
              <>
                <p className={css.aiResultTitle}>{t("panel.notes.ai.result.notApplied")}</p>
                <Markdown>{aiResult.text}</Markdown>
              </>
            )}
            {aiOutcome === "empty" && (
              <p className={css.aiResultTitle} data-testid="notes-ai-empty">
                {t("panel.notes.ai.result.empty")}
              </p>
            )}
            {aiOutcome === "qa" && (
              <>
                <p className={css.aiResultTitle}>{t("panel.notes.ai.result.qa")}</p>
                <div data-testid="notes-ai-answer">
                  <Markdown>{aiResult.text}</Markdown>
                </div>
              </>
            )}
            {aiOutcome === "todos" && (
              <div data-testid="notes-ai-todos-result">
                <p className={css.aiResultTitle}>
                  {t("panel.notes.ai.result.todos", { count: aiResult.todos.length })}
                </p>
                {aiResult.todos.length === 0 ? (
                  <p className={css.inspectorEmpty}>{t("panel.notes.ai.result.todosEmpty")}</p>
                ) : (
                  <>
                    <ul className={css.todoList}>
                      {aiResult.todos.map((todo, idx) => (
                        <li key={`${todo.title}-${idx}`} className={css.todoItem}>
                          <div className={css.todoMain}>
                            <span className={css.todoTitle} data-testid={`notes-ai-todo-${idx}`}>
                              {todo.title}
                            </span>
                            {todo.dueAt !== null && (
                              <span className={css.todoDue}>
                                {t("panel.notes.ai.todoDue", {
                                  time: formatRelativeTime(todo.dueAt),
                                })}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            className={css.smallButton}
                            data-testid={`notes-ai-todo-add-${idx}`}
                            disabled={todoAdded[idx] === true || addingTodos}
                            onClick={() => onAddTodo(todo, idx)}
                          >
                            {todoAdded[idx] === true
                              ? t("panel.notes.ai.todoAdded")
                              : t("panel.notes.ai.todoAdd")}
                          </button>
                        </li>
                      ))}
                    </ul>
                    {pendingTodos > 0 && (
                      <button
                        type="button"
                        className={css.primaryButton}
                        data-testid="notes-ai-todos-add-all"
                        disabled={addingTodos}
                        onClick={onAddAllTodos}
                      >
                        {t("panel.notes.ai.todosAddAll")}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <section className={css.inspectorSection} aria-label={t("panel.notes.revisions.label")}>
        <h3 className={css.inspectorHeading}>{t("panel.notes.revisions.label")}</h3>
        {revisions.length === 0 ? (
          <p className={css.inspectorEmpty} data-testid="notes-revisions-empty">
            {t("panel.notes.revisions.empty")}
          </p>
        ) : (
          <ul className={css.revisionList} data-testid="notes-revisions">
            {revisions.map((rev) => (
              <li
                key={rev.id}
                className={css.revisionItem}
                data-testid={`notes-revision-${rev.id}`}
              >
                <div className={css.revisionMeta}>
                  <span className={css.revisionReason}>
                    {t(`panel.notes.revisions.reason.${rev.reason}`)}
                  </span>
                  <span className={css.revisionTime}>{formatRelativeTime(rev.createdAt)}</span>
                  <span className={css.revisionSize}>{rev.size}</span>
                </div>
                <button
                  type="button"
                  className={css.smallButton}
                  data-testid={`notes-revision-restore-${rev.id}`}
                  disabled={restoringId !== null}
                  onClick={() => onRestore(rev.id)}
                >
                  {restoringId === rev.id
                    ? t("panel.notes.revisions.restoring")
                    : t("panel.notes.revisions.restore")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
