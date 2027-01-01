// panels/code/EditorArea.tsx — 中上：多标签编辑器（标签栏 + 未保存提示 + 保存 + 外部修改/只读/错误横幅 + CodeMirror 6）。

import type { ReactNode } from "react";
import { EmptyState, LoadingState } from "@/ui/kit";
import { Button } from "@/ui/primitives";
import { CodeEditor } from "./EditorHost";
import { ErrorBox } from "./parts";
import type { CodeController } from "./useCode";
import css from "./code.module.css";

export function EditorArea(props: { c: CodeController }): ReactNode {
  const { c } = props;
  const t = c.t;
  const tab = c.activeTab;
  const pending =
    c.closeConfirmPath === null ? undefined : c.tabs.find((x) => x.path === c.closeConfirmPath);
  return (
    <section
      className={css.editorArea}
      data-testid="code-editor-area"
      aria-label={t("panel.code.editor.tabsLabel")}
    >
      <div
        className={css.tabBar}
        role="tablist"
        aria-label={t("panel.code.editor.tabsLabel")}
        data-testid="code-tabs"
      >
        {c.tabs.map((item) => {
          const active = item.path === c.activeTabPath;
          const dirty = item.content !== item.saved;
          return (
            <div
              key={item.path}
              className={active ? css.tabActive : css.tab}
              data-testid="code-tab"
              data-path={item.path}
              data-rel={item.rel}
              data-active={active ? "true" : "false"}
              data-dirty={dirty ? "true" : "false"}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className={css.tabLabel}
                title={item.rel}
                data-testid="code-tab-label"
                onClick={() => {
                  c.selectTab(item.path);
                }}
              >
                {dirty && (
                  <span
                    className={css.tabDirty}
                    data-testid="code-tab-dirty"
                    aria-label={t("panel.code.editor.unsaved")}
                  >
                    ●
                  </span>
                )}
                <span className={css.tabName}>{item.name}</span>
              </button>
              <button
                type="button"
                className={css.tabClose}
                aria-label={t("panel.code.editor.close", { name: item.name })}
                data-testid="code-tab-close"
                onClick={() => {
                  c.closeTab(item.path);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      {pending !== undefined && (
        <div
          className={css.banner}
          role="alertdialog"
          aria-label={t("panel.code.editor.closeConfirm", { name: pending.name })}
          data-testid="code-close-confirm"
        >
          <span className={css.bannerText}>
            {t("panel.code.editor.closeConfirm", { name: pending.name })}
          </span>
          <div className={css.bannerActions}>
            <Button
              variant="ghost"
              size="sm"
              data-testid="code-close-cancel"
              onClick={c.cancelClose}
            >
              {t("panel.code.editor.closeCancel")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              data-testid="code-close-discard"
              onClick={() => {
                c.confirmClose(pending.path, false);
              }}
            >
              {t("panel.code.editor.closeDiscard")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-testid="code-close-save"
              onClick={() => {
                c.confirmClose(pending.path, true);
              }}
            >
              {t("panel.code.editor.closeSave")}
            </Button>
          </div>
        </div>
      )}

      {tab === null ? (
        <div className={css.editorEmpty} data-testid="code-editor-empty">
          <EmptyState
            title={t("panel.code.editor.empty")}
            description={t("panel.code.editor.emptyHint")}
            testId="code-editor-empty-state"
          />
        </div>
      ) : (
        <>
          <div className={css.editorHeader}>
            <span className={css.editorPath} title={tab.path} data-testid="code-editor-path">
              {tab.rel}
            </span>
            <div className={css.editorActions}>
              {tab.content !== tab.saved && (
                <span className={css.unsavedBadge} data-testid="code-editor-unsaved">
                  {t("panel.code.editor.unsaved")}
                </span>
              )}
              <Button
                variant="outline"
                size="sm"
                data-testid="code-editor-save"
                title={t("panel.code.editor.saveShortcut")}
                disabled={
                  tab.status !== "ready" || tab.readOnly || tab.saving || tab.content === tab.saved
                }
                onClick={() => {
                  void c.saveTab();
                }}
              >
                {tab.saving ? t("panel.code.editor.saving") : t("panel.code.editor.save")}
              </Button>
            </div>
          </div>

          {tab.status === "loading" && (
            <div className={css.editorBusy} data-testid="code-editor-loading">
              <LoadingState
                label={t("panel.code.editor.loading")}
                testId="code-editor-loading-state"
              />
            </div>
          )}

          {tab.status === "error" && (
            <ErrorBox
              title={t("panel.code.editor.error")}
              error={tab.error}
              testId="code-editor-error"
              actions={
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="code-editor-error-reload"
                  onClick={() => {
                    c.reloadTabAction(tab.path);
                  }}
                >
                  {t("panel.code.editor.reload")}
                </Button>
              }
            />
          )}

          {tab.status === "ready" && (
            <>
              {tab.external !== null && (
                <div
                  className={css.banner}
                  role="status"
                  data-testid="code-external-banner"
                  data-absent={tab.external.absent ? "true" : "false"}
                >
                  <span className={css.bannerText}>
                    {tab.external.absent
                      ? t("panel.code.editor.externalDeleted")
                      : t("panel.code.editor.externalChanged")}
                  </span>
                  <div className={css.bannerActions}>
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid="code-editor-ignore-external"
                      onClick={() => {
                        c.ignoreExternal(tab.path);
                      }}
                    >
                      {t("panel.code.editor.ignore")}
                    </Button>
                    {!tab.external.absent && (
                      <Button
                        variant="outline"
                        size="sm"
                        data-testid="code-editor-reload"
                        onClick={() => {
                          c.reloadTabAction(tab.path);
                        }}
                      >
                        {t("panel.code.editor.reload")}
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {tab.readOnly && (
                <p className={css.readonlyBadge} data-testid="code-editor-readonly">
                  {tab.readOnlyReason === "binary"
                    ? t("panel.code.editor.readOnlyBinary")
                    : t("panel.code.editor.readOnlyTruncated", { lines: tab.shownLines })}
                </p>
              )}
              {tab.saveError !== null && (
                <ErrorBox
                  title={t("panel.code.editor.saveFailed")}
                  error={tab.saveError}
                  testId="code-editor-save-error"
                  actions={
                    <span className={css.hint}>{t("panel.code.editor.saveFailedHint")}</span>
                  }
                />
              )}
              <div className={css.editorBody}>
                <CodeEditor
                  key={tab.path}
                  value={tab.content}
                  language={tab.language}
                  readOnly={tab.readOnly}
                  ariaLabel={t("panel.code.editor.path")}
                  testId="code-editor"
                  onChange={(value) => {
                    c.editTab(tab.path, value);
                  }}
                  onSave={() => {
                    void c.saveTab(tab.path);
                  }}
                />
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
