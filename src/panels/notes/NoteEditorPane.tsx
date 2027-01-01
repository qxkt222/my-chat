// panels/notes/NoteEditorPane.tsx — 笔记面板中栏：标题 / 工具栏（Markdown 命令 + 视图模式 + 置顶·收藏·保存·删除）
// / 标签编辑 / CodeMirror 编辑区 + 预览分屏 / 字数与保存状态条。
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { Markdown } from "@/ui/kit";
import type { NotesT } from "./i18n";
import type { NoteDetail } from "./types";
import {
  applyToolbarCommand,
  countText,
  errorMessageOf,
  extractErrorCode,
  formatRelativeTime,
  type ToolbarCommand,
} from "./logic";
import {
  MarkdownEditor,
  type EditorJump,
  type EditorSelection,
  type SelectionRequest,
} from "./MarkdownEditor";
import { ErrorBanner } from "./ErrorBanner";
import css from "./notes.module.css";

export type EditorMode = "edit" | "split" | "preview";
export type SaveState = "idle" | "saving" | "saved" | "error";

export interface NoteEditorPaneProps {
  t: NotesT;
  detailStatus: "idle" | "loading" | "ready" | "error";
  detailError: unknown;
  detail: NoteDetail | null;
  onRetryDetail: () => void;
  title: string;
  onTitleChange: (value: string) => void;
  content: string;
  onContentChange: (value: string) => void;
  tags: string[];
  onAddTag: (tag: string) => void;
  onRemoveTag: (tag: string) => void;
  pinned: boolean;
  favorite: boolean;
  onToggleMeta: (field: "pinned" | "favorite", next: boolean) => void;
  mode: EditorMode;
  onModeChange: (mode: EditorMode) => void;
  saveState: SaveState;
  saveStamp: string | null;
  saveError: unknown;
  dirty: boolean;
  onSave: () => void;
  deleting: boolean;
  onDelete: () => void;
  jump: EditorJump | null;
  onCreateNote: () => void;
  creating: boolean;
}

const TOOLBAR_COMMANDS: readonly ToolbarCommand[] = [
  "bold",
  "heading",
  "list",
  "quote",
  "code",
  "link",
  "table",
];

export function NoteEditorPane(props: NoteEditorPaneProps): ReactNode {
  const {
    t,
    detailStatus,
    detailError,
    detail,
    onRetryDetail,
    title,
    onTitleChange,
    content,
    onContentChange,
    tags,
    onAddTag,
    onRemoveTag,
    pinned,
    favorite,
    onToggleMeta,
    mode,
    onModeChange,
    saveState,
    saveStamp,
    saveError,
    dirty,
    onSave,
    deleting,
    onDelete,
    jump,
    onCreateNote,
    creating,
  } = props;

  const [tagInput, setTagInput] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selection, setSelection] = useState<EditorSelection>({
    start: 0,
    end: 0,
    line: 1,
    col: 1,
  });
  const [selectionRequest, setSelectionRequest] = useState<SelectionRequest | null>(null);

  // 工具栏点击是当前渲染的 DOM 事件处理器：直接读本次渲染闭包里的 content / selection（无陈旧 ref 问题）。
  const runCommand = (command: ToolbarCommand): void => {
    const res = applyToolbarCommand(content, selection.start, selection.end, command);
    onContentChange(res.text);
    setSelectionRequest((prev) => ({
      start: res.selStart,
      end: res.selEnd,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  const submitTag = (): void => {
    const value = tagInput.trim();
    if (value === "") return;
    onAddTag(value);
    setTagInput("");
  };

  if (detailStatus === "idle") {
    return (
      <section className={css.editorPane} data-testid="notes-editor-pane">
        <div className={css.centerPlaceholder} data-testid="notes-editor-empty">
          <h3 className={css.stateTitle}>{t("panel.notes.editor.empty.title")}</h3>
          <p className={css.stateDesc}>{t("panel.notes.editor.empty.desc")}</p>
          <button
            type="button"
            className={css.primaryButton}
            data-testid="notes-empty-create-2"
            disabled={creating}
            onClick={onCreateNote}
          >
            {t("panel.notes.action.new")}
          </button>
        </div>
      </section>
    );
  }
  if (detailStatus === "loading") {
    return (
      <section className={css.editorPane} data-testid="notes-editor-pane">
        <div
          className={css.centerPlaceholder}
          role="status"
          aria-busy="true"
          data-testid="notes-editor-loading"
        >
          <p className={css.stateDesc}>{t("panel.notes.editor.loading")}</p>
        </div>
      </section>
    );
  }
  if (detailStatus === "error" || detail === null) {
    return (
      <section className={css.editorPane} data-testid="notes-editor-pane">
        <ErrorBanner
          error={detailError}
          t={t}
          onRetry={onRetryDetail}
          testId="notes-detail-error"
        />
      </section>
    );
  }

  const counts = countText(content);

  let saveText: string;
  let saveTone: string;
  if (saveState === "saving") {
    saveText = t("panel.notes.status.saving");
    saveTone = "saving";
  } else if (saveState === "error") {
    saveText = t("panel.notes.status.error", { message: errorMessageOf(saveError) });
    saveTone = "error";
  } else if (dirty) {
    saveText = t("panel.notes.status.unsaved");
    saveTone = "dirty";
  } else if (saveState === "saved") {
    saveText =
      saveStamp !== null
        ? t("panel.notes.status.saved", { time: formatRelativeTime(saveStamp) })
        : t("panel.notes.status.savedNoTime");
    saveTone = "saved";
  } else {
    saveText = t("panel.notes.status.idle");
    saveTone = "idle";
  }

  return (
    <section
      className={css.editorPane}
      data-testid="notes-editor-pane"
      aria-label={t("panel.notes.editor.paneLabel")}
    >
      <div className={css.editorHead}>
        <input
          className={css.titleInput}
          data-testid="notes-title-input"
          aria-label={t("panel.notes.editor.titleLabel")}
          placeholder={t("panel.notes.editor.titlePlaceholder")}
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
        />
        <div
          className={css.editorToolbar}
          role="toolbar"
          aria-label={t("panel.notes.toolbar.label")}
        >
          {TOOLBAR_COMMANDS.map((cmd) => (
            <button
              key={cmd}
              type="button"
              className={css.toolButton}
              data-testid={`notes-toolbar-${cmd}`}
              title={t(`panel.notes.toolbar.${cmd}`)}
              aria-label={t(`panel.notes.toolbar.${cmd}`)}
              onClick={() => runCommand(cmd)}
            >
              {t(`panel.notes.toolbar.${cmd}`)}
            </button>
          ))}
          <span className={css.toolbarSpacer} />
          <div
            className={css.modeGroup}
            role="group"
            aria-label={t("panel.notes.editor.modeLabel")}
          >
            {(["edit", "split", "preview"] as const).map((m) => (
              <button
                key={m}
                type="button"
                className={clsx(css.toolButton, mode === m && css.toolButtonActive)}
                data-testid={`notes-mode-${m}`}
                aria-pressed={mode === m}
                onClick={() => onModeChange(m)}
              >
                {t(`panel.notes.editor.mode.${m}`)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={clsx(css.toolButton, pinned && css.toolButtonActive)}
            data-testid="notes-toggle-pin"
            aria-pressed={pinned}
            onClick={() => onToggleMeta("pinned", !pinned)}
          >
            {t(pinned ? "panel.notes.row.unpinShort" : "panel.notes.row.pinShort")}
          </button>
          <button
            type="button"
            className={clsx(css.toolButton, favorite && css.toolButtonActive)}
            data-testid="notes-toggle-favorite"
            aria-pressed={favorite}
            onClick={() => onToggleMeta("favorite", !favorite)}
          >
            {favorite ? "★" : "☆"}
          </button>
          <button
            type="button"
            className={css.toolButton}
            data-testid="notes-save"
            disabled={saveState === "saving"}
            onClick={onSave}
          >
            {saveState === "saving" ? t("panel.notes.action.saving") : t("panel.notes.action.save")}
          </button>
          {!confirmDelete ? (
            <button
              type="button"
              className={css.dangerGhostButton}
              data-testid="notes-delete"
              disabled={deleting}
              onClick={() => setConfirmDelete(true)}
            >
              {t("panel.notes.action.delete")}
            </button>
          ) : (
            <span className={css.confirmInline} data-testid="notes-delete-confirm-box">
              <span className={css.confirmText}>{t("panel.notes.action.deleteConfirm")}</span>
              <button
                type="button"
                className={css.dangerButton}
                data-testid="notes-delete-confirm"
                disabled={deleting}
                onClick={() => {
                  setConfirmDelete(false);
                  onDelete();
                }}
              >
                {t("panel.notes.action.confirmDelete")}
              </button>
              <button
                type="button"
                className={css.smallButton}
                data-testid="notes-delete-cancel"
                onClick={() => setConfirmDelete(false)}
              >
                {t("panel.notes.action.cancel")}
              </button>
            </span>
          )}
        </div>
        <div className={css.tagEditor}>
          {tags.map((tag) => (
            <span key={tag} className={css.tagChip}>
              #{tag}
              <button
                type="button"
                className={css.tagRemove}
                data-testid={`notes-tag-remove-${tag}`}
                aria-label={t("panel.notes.tags.remove", { tag })}
                onClick={() => onRemoveTag(tag)}
              >
                ×
              </button>
            </span>
          ))}
          <input
            className={css.tagInput}
            data-testid="notes-tag-input"
            aria-label={t("panel.notes.tags.placeholder")}
            placeholder={t("panel.notes.tags.placeholder")}
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitTag();
              }
            }}
          />
          <button
            type="button"
            className={css.smallButton}
            data-testid="notes-tag-add"
            disabled={tagInput.trim() === ""}
            onClick={submitTag}
          >
            {t("panel.notes.tags.add")}
          </button>
        </div>
      </div>

      <div className={clsx(css.workspace, mode === "split" && css.workspaceSplit)}>
        {mode !== "preview" && (
          <div className={css.editorWrap} data-testid="notes-editor-wrap">
            <MarkdownEditor
              value={content}
              onChange={onContentChange}
              onSave={onSave}
              onSelection={setSelection}
              placeholder={t("panel.notes.editor.placeholder")}
              ariaLabel={t("panel.notes.editor.contentLabel")}
              testId="notes-editor"
              jump={jump}
              selectionRequest={selectionRequest}
            />
          </div>
        )}
        {mode !== "edit" && (
          <div className={css.previewWrap} data-testid="notes-preview">
            {content.trim() === "" ? (
              <p className={css.previewEmpty}>{t("panel.notes.editor.previewEmpty")}</p>
            ) : (
              <Markdown className={clsx(css.previewMarkdown)}>{content}</Markdown>
            )}
          </div>
        )}
      </div>

      {saveState === "error" && (
        <div className={css.saveErrorRow}>
          <ErrorBanner
            error={saveError}
            t={t}
            titleKey="panel.notes.error.saveTitle"
            onRetry={onSave}
            testId="notes-save-error"
          />
        </div>
      )}

      <footer className={css.statusBar}>
        <span className={css.statusItem} data-testid="notes-wordcount">
          {t("panel.notes.status.words", { words: counts.words, chars: counts.chars })}
        </span>
        <span className={css.statusItem} data-testid="notes-cursor">
          {t("panel.notes.status.cursor", { line: selection.line, col: selection.col })}
        </span>
        <span className={css.statusItem} data-testid="notes-revision-hint">
          {detail.note.id}
        </span>
        <span className={css.statusSpacer} />
        {extractErrorCode(saveError) !== "" && saveState === "error" && (
          <code className={css.statusCode}>{extractErrorCode(saveError)}</code>
        )}
        <span
          className={clsx(css.statusItem, css.saveStatus)}
          data-testid="notes-save-status"
          data-state={saveTone}
          role="status"
        >
          {saveText}
        </span>
      </footer>
    </section>
  );
}
