// panels/notes/index.tsx — 笔记面板（W9-A 真实实现；替换 W3-C 占位）。
// 三栏：左（文件夹树 + 标签 + 置顶/收藏 + 虚拟化笔记列表 + 全文搜索）/ 中（CodeMirror 6 Markdown 编辑 +
// 预览分屏 + 工具栏/字数/保存状态）/ 右 Inspector（大纲、[[双链]] 反链、修订历史、AI 动作）。
// 数据面只经 kernel.rpc：`notes` ns（+ 提取待办写 todo/create；AI 动作 = notes/aiAction 辅助模型槽链）。
// `@笔记` 引用源：uiServices.registerReferenceSource({id:'notes.list'}) → 命令面板/聊天输入框 @ 可引用笔记。
// 导入：host.dialog.openFile + host.fs.readText → notes/import；导出：notes/export → 写 host.fs（v6/files/exports/notes/…）
// 并复制到 host.clipboard（宿主无保存对话框：见报告「缺口」）。消息分片 src/lib/i18n/v6/notes.ts。
// 状态与动作集中在 ./useNotes.ts（自定义 hook）；本文件只做呈现。
import { useMemo, type ReactNode } from "react";
import clsx from "clsx";
import type { PanelProps } from "../types";
import { createNotesT } from "./i18n";
import { useNotesController } from "./useNotes";
import { NoteSidebar } from "./NoteSidebar";
import { NoteEditorPane } from "./NoteEditorPane";
import { NoteInspector } from "./NoteInspector";
import css from "./notes.module.css";

export default function NotesPanel(props: PanelProps): ReactNode {
  const { navigate, i18n } = props;
  const t = useMemo(() => createNotesT(i18n), [i18n]);
  const c = useNotesController(props);

  const header = (
    <header className={css.topbar}>
      <div className={css.titleBlock}>
        <h2 className={css.title}>{t("panel.notes.title")}</h2>
        <p className={css.subtitle}>{t("panel.notes.subtitle")}</p>
      </div>
    </header>
  );

  if (c.kernelState !== "ready") {
    return (
      <div className={css.panel} data-panel="notes" data-testid="panel-notes">
        {header}
        <div
          className={css.kernelNotice}
          role="status"
          data-testid="notes-kernel-not-ready"
          data-state={c.kernelState}
        >
          <strong className={css.stateTitle}>{t("panel.notes.kernel.notReady")}</strong>
          <span className={css.stateDesc}>{t("panel.notes.kernel.notReadyHint")}</span>
          <span className={clsx(css.sideHint)}>
            {t("panel.notes.kernel.state", { state: c.kernelState })}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={css.panel} data-panel="notes" data-testid="panel-notes">
      <header className={css.topbar}>
        <div className={css.titleBlock}>
          <h2 className={css.title}>{t("panel.notes.title")}</h2>
          <p className={css.subtitle}>{t("panel.notes.subtitle")}</p>
        </div>
        <input
          className={css.searchInput}
          type="search"
          data-testid="notes-search"
          aria-label={t("panel.notes.search.label")}
          placeholder={t("panel.notes.search.placeholder")}
          value={c.query}
          onChange={(e) => c.changeQuery(e.target.value)}
        />
        <div className={css.topActions}>
          <button
            type="button"
            className={css.primaryButton}
            data-testid="notes-new"
            disabled={c.busy !== null}
            onClick={() => {
              void c.handleCreate();
            }}
          >
            {t("panel.notes.action.new")}
          </button>
          <button
            type="button"
            className={css.smallButton}
            data-testid="notes-daily"
            disabled={c.busy !== null}
            onClick={() => {
              void c.handleDaily();
            }}
          >
            {t("panel.notes.action.daily")}
          </button>
          <button
            type="button"
            className={css.smallButton}
            data-testid="notes-import"
            disabled={c.busy !== null}
            onClick={() => {
              void c.handleImport();
            }}
          >
            {t("panel.notes.action.import")}
          </button>
          <button
            type="button"
            className={css.smallButton}
            data-testid="notes-export"
            disabled={c.busy !== null}
            onClick={() => {
              void c.handleExport();
            }}
          >
            {t("panel.notes.action.export")}
          </button>
          <button
            type="button"
            className={css.smallButton}
            data-testid="notes-refresh"
            onClick={() => c.reloadLists()}
          >
            {t("panel.notes.action.refresh")}
          </button>
        </div>
      </header>

      {c.notice !== null && (
        <div
          className={clsx(css.notice, c.notice.kind === "error" && css.noticeError)}
          role={c.notice.kind === "error" ? "alert" : "status"}
          data-testid="notes-notice"
          data-kind={c.notice.kind}
        >
          <span className={css.noticeText}>{c.notice.text}</span>
          <button
            type="button"
            className={css.linkButton}
            data-testid="notes-notice-dismiss"
            aria-label={t("panel.notes.action.dismiss")}
            onClick={() => c.setNotice(null)}
          >
            ×
          </button>
        </div>
      )}

      <div className={css.columns}>
        <NoteSidebar
          t={t}
          filter={c.filter}
          onSelectFilter={c.changeFilter}
          folderTree={c.folderTree}
          tagCounts={c.tagCounts}
          notes={c.visibleNotes}
          listStatus={c.listStatus}
          listError={c.listError}
          onRetryList={c.reloadLists}
          query={c.query}
          onQueryChange={c.changeQuery}
          searchActive={c.searchActive}
          searchResults={c.searchResults}
          searchMeta={c.searchMeta}
          searchStatus={c.searchStatus}
          searchError={c.searchError}
          selectedId={c.activeId}
          onSelectNote={c.selectNote}
          onToggleMeta={(id, field, next) => {
            void c.handleToggleMeta(id, field, next);
          }}
          onCreateNote={() => {
            void c.handleCreate();
          }}
          creating={c.busy === "create"}
          onCreateFolder={c.handleCreateFolder}
          onDeleteFolder={(id) => {
            void c.handleDeleteFolder(id);
          }}
        />
        <NoteEditorPane
          key={c.activeId ?? "none"}
          t={t}
          detailStatus={c.detailStatus}
          detailError={c.detailError}
          detail={c.activeId === null ? null : c.detail}
          onRetryDetail={c.retryDetail}
          title={c.draftTitle}
          onTitleChange={c.handleTitleChange}
          content={c.draftContent}
          onContentChange={c.handleContentChange}
          tags={c.draftTags}
          onAddTag={c.handleAddTag}
          onRemoveTag={c.handleRemoveTag}
          pinned={c.draftPinned}
          favorite={c.draftFavorite}
          onToggleMeta={(field, next) => {
            if (c.activeId !== null) void c.handleToggleMeta(c.activeId, field, next);
          }}
          mode={c.mode}
          onModeChange={c.setMode}
          saveState={c.saveState}
          saveStamp={c.saveStamp}
          saveError={c.saveError}
          dirty={c.dirty}
          onSave={() => {
            void c.saveNow();
          }}
          deleting={c.busy === "delete"}
          onDelete={() => {
            void c.handleDelete();
          }}
          jump={c.jump}
          onCreateNote={() => {
            void c.handleCreate();
          }}
          creating={c.busy === "create"}
        />
        <NoteInspector
          t={t}
          detail={c.detail}
          outline={c.outline}
          onJump={c.handleJump}
          onOpenNote={c.selectNote}
          revisions={c.revisions}
          restoringId={c.restoringId}
          onRestore={(revisionId) => {
            void c.handleRestore(revisionId);
          }}
          aiBusy={c.aiBusy}
          aiError={c.aiError}
          aiResult={c.aiResult}
          aiOutcome={c.aiOutcome}
          onRunAi={(action, extras) => {
            void c.handleRunAi(action, extras);
          }}
          onAddTodo={(todo, index) => {
            void c.handleAddTodo(todo, index);
          }}
          onAddAllTodos={() => {
            void c.handleAddAllTodos();
          }}
          todoAdded={c.todoAdded}
          addingTodos={c.addingTodos}
          navigate={navigate}
        />
      </div>
    </div>
  );
}
