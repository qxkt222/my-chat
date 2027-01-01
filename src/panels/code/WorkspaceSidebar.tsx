// panels/code/WorkspaceSidebar.tsx — 左栏：工作区切换器（DSH workspace 注册表 + 本地默认工作区）、添加工作区、
// 快速打开（workspaceFiles/search）与文件树（workspaceFiles/list；目录懒展开；变更标记来自变更列表）。

import { useState, type ReactNode } from "react";
import { Button, Input } from "@/ui/primitives";
import { formatError } from "./logic";
import { ErrorBox, InlineError } from "./parts";
import type { TreeNode } from "./types";
import type { CodeController } from "./useCode";
import css from "./code.module.css";

function QuickOpen(props: { c: CodeController }): ReactNode {
  const { c } = props;
  const t = c.t;
  const query = c.quick.query;
  return (
    <div className={css.quickOpen} data-testid="code-quick-open">
      <Input
        autoFocus
        className={css.inputWide ?? ""}
        value={query}
        placeholder={t("panel.code.quick.placeholder")}
        aria-label={t("panel.code.quick.label")}
        data-testid="code-quick-open-input"
        onChange={(e) => {
          c.setQuickQuery(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            c.closeQuick();
          } else if (e.key === "Enter") {
            const first = c.quick.hits[0];
            if (first !== undefined) {
              e.preventDefault();
              c.openFile(first.rel);
            }
          }
        }}
      />
      {query.trim() === "" ? (
        <p className={css.hint} data-testid="code-quick-empty">
          {t("panel.code.quick.empty")}
        </p>
      ) : c.quick.status === "searching" ? (
        <p className={css.hint} data-testid="code-quick-searching">
          {t("panel.code.quick.searching")}
        </p>
      ) : c.quick.status === "error" ? (
        <p className={css.inlineError} role="alert" data-testid="code-quick-error">
          {t("panel.code.quick.failed", { message: formatError(c.quick.error) })}
        </p>
      ) : c.quick.hits.length === 0 ? (
        <p className={css.hint} data-testid="code-quick-no-results">
          {t("panel.code.quick.noResults")}
        </p>
      ) : (
        <ul className={css.quickList} data-testid="code-quick-open-results">
          {c.quick.hits.map((hit) => (
            <li key={hit.rel}>
              <button
                type="button"
                className={css.quickItem}
                data-testid="code-quick-hit"
                data-rel={hit.rel}
                onClick={() => {
                  c.openFile(hit.rel);
                }}
              >
                <span className={css.quickItemName}>{hit.name}</span>
                <span className={css.quickItemPath}>{hit.rel}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className={css.hint}>{t("panel.code.quick.hint")}</p>
    </div>
  );
}

function TreeEntry(props: { c: CodeController; entry: TreeNode; depth: number }): ReactNode {
  const { c, entry, depth } = props;
  const t = c.t;
  const isDir = entry.type === "directory";
  const open = c.expanded[entry.rel] === true;
  const changed = c.changes.some(
    (row) => row.rel === entry.rel || row.rel.startsWith(`${entry.rel}/`)
  );
  const dirState = isDir ? c.tree[entry.rel] : undefined;
  const pad = `calc(var(--mc-gap) * ${depth * 1.25 + 0.5})`;
  const label = isDir
    ? t(open ? "panel.code.tree.collapse" : "panel.code.tree.expand", { name: entry.name })
    : entry.name;
  return (
    <div className={css.treeBranch} role="none">
      <button
        type="button"
        role="treeitem"
        aria-expanded={isDir ? open : undefined}
        aria-label={label}
        className={css.treeNode}
        style={{ paddingLeft: pad }}
        data-testid="code-tree-node"
        data-rel={entry.rel}
        data-type={entry.type}
        data-changed={changed ? "true" : "false"}
        onClick={() => {
          if (isDir) c.toggleDir(entry.rel);
          else if (entry.type === "file") c.openFile(entry.rel);
        }}
      >
        <span className={css.treeIcon} aria-hidden="true">
          {isDir ? (open ? "▾" : "▸") : entry.type === "file" ? "•" : "◦"}
        </span>
        <span className={css.treeName}>{entry.name}</span>
        {changed && (
          <span
            className={css.treeChangedDot}
            data-testid="code-tree-changed"
            aria-label={t("panel.code.tree.changed")}
            title={t("panel.code.tree.changed")}
          />
        )}
      </button>
      {isDir && open && (
        <div role="group" className={css.treeChildren}>
          {dirState === undefined ||
          (dirState.status === "loading" && dirState.entries.length === 0) ? (
            <p className={css.treeHint} data-testid="code-tree-child-loading">
              {t("panel.code.tree.loadingShort")}
            </p>
          ) : dirState.status === "error" ? (
            <div className={css.treeHint}>
              <InlineError
                error={
                  dirState.error ?? {
                    code: "code/dir-error",
                    message: t("panel.code.tree.error"),
                  }
                }
                testId="code-tree-child-error"
              >
                <button
                  type="button"
                  className={css.linkBtn}
                  data-testid="code-tree-child-retry"
                  onClick={() => {
                    c.refreshDir(entry.rel);
                  }}
                >
                  {t("panel.code.tree.retry")}
                </button>
              </InlineError>
            </div>
          ) : dirState.entries.length === 0 ? (
            <p className={css.treeHint} data-testid="code-tree-child-empty">
              {t("panel.code.tree.empty")}
            </p>
          ) : (
            dirState.entries.map((child) => (
              <TreeEntry key={child.rel} c={c} entry={child} depth={depth + 1} />
            ))
          )}
        </div>
      )}
    </div>
  );
}

function FileTree(props: { c: CodeController }): ReactNode {
  const { c } = props;
  const t = c.t;
  const root = c.tree[""];
  if (root === undefined || (root.status === "loading" && root.entries.length === 0)) {
    return (
      <p className={css.hint} data-testid="code-tree-loading">
        {t("panel.code.tree.loading")}
      </p>
    );
  }
  if (root.status === "error") {
    return (
      <ErrorBox
        title={t("panel.code.tree.error")}
        error={root.error}
        testId="code-tree-error"
        actions={
          <Button
            variant="outline"
            size="sm"
            data-testid="code-tree-retry"
            onClick={() => {
              c.refreshDir("");
            }}
          >
            {t("panel.code.tree.retry")}
          </Button>
        }
      />
    );
  }
  if (root.entries.length === 0) {
    return (
      <p className={css.hint} data-testid="code-tree-empty">
        {t("panel.code.tree.empty")}
      </p>
    );
  }
  return (
    <div
      className={css.tree}
      role="tree"
      aria-label={t("panel.code.tree.label")}
      data-testid="code-file-tree"
    >
      {root.entries.map((entry) => (
        <TreeEntry key={entry.rel} c={c} entry={entry} depth={0} />
      ))}
      {root.truncated && (
        <p className={css.hint} data-testid="code-tree-truncated">
          {t("panel.code.tree.truncated")}
        </p>
      )}
    </div>
  );
}

export function WorkspaceSidebar(props: { c: CodeController }): ReactNode {
  const { c } = props;
  const t = c.t;
  const [pathInput, setPathInput] = useState("");
  const selectedValue = c.workspaces.some((w) => w.path === c.activePath)
    ? (c.activePath ?? "")
    : "";
  return (
    <aside
      className={css.sidebar}
      data-testid="code-sidebar"
      aria-label={t("panel.code.workspace.label")}
    >
      <section className={css.sidebarSection}>
        <h3 className={css.sectionTitle}>{t("panel.code.workspace.label")}</h3>
        <select
          className={css.selectWide}
          value={selectedValue}
          aria-label={t("panel.code.workspace.selectLabel")}
          data-testid="code-workspace-select"
          onChange={(e) => {
            c.switchWorkspace(e.currentTarget.value);
          }}
        >
          {c.workspaces.length === 0 && <option value="">{t("panel.code.workspace.empty")}</option>}
          {c.workspaces.map((w) => (
            <option key={w.key} value={w.path}>
              {w.registered ? w.title : `${w.title} · ${t("panel.code.workspace.localBadge")}`}
            </option>
          ))}
        </select>
        <Input
          className={css.inputWide ?? ""}
          value={pathInput}
          placeholder={t("panel.code.workspace.pathPlaceholder")}
          aria-label={t("panel.code.workspace.pathLabel")}
          data-testid="code-workspace-path-input"
          onChange={(e) => {
            setPathInput(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            void c.addWorkspace(pathInput).then((ok) => {
              if (ok) setPathInput("");
            });
          }}
        />
        <div className={css.btnRow}>
          <Button
            variant="outline"
            size="sm"
            data-testid="code-workspace-add"
            disabled={c.workspaceBusy}
            onClick={() => {
              void c.addWorkspace(pathInput).then((ok) => {
                if (ok) setPathInput("");
              });
            }}
          >
            {t("panel.code.workspace.add")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="code-workspace-browse"
            disabled={c.workspaceBusy}
            onClick={() => {
              void c.pickWorkspace();
            }}
          >
            {t("panel.code.workspace.browse")}
          </Button>
        </div>
        {c.workspaceError !== null && (
          <InlineError error={c.workspaceError} testId="code-workspace-error">
            <button
              type="button"
              className={css.linkBtn}
              data-testid="code-workspace-error-dismiss"
              onClick={c.dismissWorkspaceError}
            >
              {t("panel.code.assistant.dismiss")}
            </button>
          </InlineError>
        )}
      </section>

      <section className={css.sidebarSectionGrow}>
        <div className={css.sectionHead}>
          <h3 className={css.sectionTitle}>{t("panel.code.workspace.files")}</h3>
          <div className={css.btnRow}>
            <Button
              variant="ghost"
              size="sm"
              data-testid="code-quick-open-btn"
              onClick={c.openQuick}
            >
              {t("panel.code.quick.label")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              data-testid="code-tree-refresh"
              onClick={() => {
                c.refreshDir("");
              }}
            >
              {t("panel.code.workspace.refresh")}
            </Button>
          </div>
        </div>
        {c.quickOpen && <QuickOpen c={c} />}
        <FileTree c={c} />
      </section>
    </aside>
  );
}
