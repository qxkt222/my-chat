// panels/memory/MemoryListTab.tsx — 「记忆库」tab：记忆 CRUD、启用开关、权重/标签、标签筛选、
// 持久化来源显示与向量修复（reembed）。
// 数据源：memory/list · save（整条 upsert：新建/编辑/启停）· delete · tags · reembed（wire 形状见 api.ts 头注）。
// 持久化来源：DSH 存储域 mychat_memory · memories 表（每条记录独立文件；RPC 视图永不带 embedding blob）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button, Input, Switch, Tag } from "@/ui/primitives";
import { ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import { MemoryDegradeView } from "./DegradeView";
import type { MemoryT } from "./i18n";
import type { DegradeKind, MemoryErrorInfo, MemoryItem, Notice, TagCount } from "./types";
import css from "./memory.module.css";

export interface MemoryListTabProps {
  kernel: KernelClient;
  t: MemoryT;
}

type EditorState = { mode: "new" } | { mode: "edit"; item: MemoryItem };

export function MemoryListTab({ kernel, t }: MemoryListTabProps): ReactNode {
  // ── 列表 / 标签 ──
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [tagCounts, setTagCounts] = useState<TagCount[]>([]);
  const [loadError, setLoadError] = useState<MemoryErrorInfo | null>(null);
  const [degrade, setDegrade] = useState<DegradeKind>(null);
  const [nonce, setNonce] = useState(0);
  const seq = useRef(0);

  // ── 过滤 / 提示 / 编辑器 ──
  const [filterText, setFilterText] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [content, setContent] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [weightText, setWeightText] = useState("1");
  const [enabled, setEnabled] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reembedding, setReembedding] = useState(false);

  const reload = (): void => {
    setStatus("loading");
    setNonce((n) => n + 1);
  };

  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    api.list(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        setMemories(res.memories);
        setTotal(res.total);
        setStatus("ready");
        setLoadError(null);
        setDegrade((cur) => (cur === "kernel" ? null : cur));
      },
      (err: unknown) => {
        if (stale || seq.current !== mine) return;
        const info = logic.toErrorInfo(err);
        setLoadError(info);
        setDegrade(logic.classifyDegrade(info.code, info.message));
        setStatus("error");
      }
    );
    api.tags(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        setTagCounts(res);
      },
      () => {
        // 标签统计失败不阻断列表
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const readOnly = degrade === "schemaTooNew";
  const summary = useMemo(
    () => logic.summarizeMemories(memories, total, tagCounts.length),
    [memories, total, tagCounts]
  );
  const filtered = useMemo(
    () => logic.filterMemories(memories, filterText, activeTag),
    [memories, filterText, activeTag]
  );

  const closeEditor = (): void => {
    setEditor(null);
    setFormError(null);
  };

  const openNew = (): void => {
    setNotice(null);
    setFormError(null);
    setPendingDelete(null);
    setContent("");
    setTagsText("");
    setWeightText("1");
    setEnabled(true);
    setEditor({ mode: "new" });
  };

  const openEdit = (item: MemoryItem): void => {
    setNotice(null);
    setFormError(null);
    setPendingDelete(null);
    setContent(item.content);
    setTagsText(item.tags.join(", "));
    setWeightText(logic.formatWeight(item.weight));
    setEnabled(item.enabled);
    setEditor({ mode: "edit", item });
  };

  const submitEditor = async (): Promise<void> => {
    if (editor === null) return;
    setFormError(null);
    const built =
      editor.mode === "edit"
        ? logic.buildSaveInput({
            id: editor.item.id,
            createdAt: editor.item.createdAt,
            content,
            tagsText,
            weightText,
            enabled,
          })
        : logic.buildSaveInput({ content, tagsText, weightText, enabled });
    if (!built.ok) {
      setFormError(
        built.error === "content"
          ? t("panel.memory.list.contentRequired")
          : t("panel.memory.list.weightInvalid")
      );
      return;
    }
    setSaving(true);
    try {
      const res = await api.save(kernel, built.input);
      setEditor(null);
      setNotice({
        kind: "ok",
        text: res.created ? t("panel.memory.list.created") : t("panel.memory.list.updated"),
      });
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setFormError(logic.describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (item: MemoryItem): Promise<void> => {
    setNotice(null);
    setBusyId(item.id);
    try {
      await api.save(kernel, logic.buildToggleInput(item));
      setNotice({ kind: "ok", text: t("panel.memory.list.updated") });
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.memory.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async (item: MemoryItem): Promise<void> => {
    setNotice(null);
    setBusyId(item.id);
    try {
      const deleted = await api.remove(kernel, item.id);
      setPendingDelete(null);
      if (deleted) {
        setNotice({ kind: "ok", text: t("panel.memory.list.deleted", { id: item.id }) });
      } else {
        setNotice({ kind: "info", text: t("panel.memory.list.deleted", { id: item.id }) });
      }
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.memory.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setBusyId(null);
    }
  };

  const runReembed = async (): Promise<void> => {
    setNotice(null);
    setReembedding(true);
    try {
      const res = await api.reembed(kernel);
      setNotice({
        kind: "ok",
        text: t("panel.memory.reembed.done", {
          total: res.total,
          updated: res.updated,
          skipped: res.skipped,
        }),
      });
      setNonce((n) => n + 1);
    } catch (err) {
      const info = logic.toErrorInfo(err);
      const dg = logic.classifyDegrade(info.code, info.message);
      if (dg !== null && dg !== "kernel") setDegrade(dg);
      setNotice({
        kind: "error",
        text: t("panel.memory.actionFailed", { message: logic.describeError(err) }),
      });
    } finally {
      setReembedding(false);
    }
  };

  if (degrade === "kernel" && status === "error") {
    return (
      <div className={css.body} data-testid="memory-list-tab">
        <MemoryDegradeView kind="kernel" t={t} onRetry={reload} testId="memory-degrade-kernel" />
      </div>
    );
  }

  return (
    <div className={css.body} data-testid="memory-list-tab">
      {degrade !== null ? (
        <MemoryDegradeView
          kind={degrade}
          t={t}
          onRetry={reload}
          testId={`memory-degrade-${degrade}`}
        />
      ) : null}

      {notice !== null ? (
        <p
          className={css.notice}
          data-kind={notice.kind}
          data-testid="memory-notice"
          role={notice.kind === "error" ? "alert" : "status"}
        >
          <span>{notice.text}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setNotice(null);
            }}
          >
            ×
          </Button>
        </p>
      ) : null}

      {status === "loading" ? (
        <LoadingState label={t("panel.memory.loading")} testId="memory-list-loading" />
      ) : status === "error" ? (
        degrade !== null ? null : (
          <ErrorState
            title={t("panel.memory.loadFailed")}
            code={loadError?.code ?? ""}
            message={loadError?.message ?? ""}
            testId="memory-list-error"
            actions={
              <Button size="sm" variant="outline" data-testid="memory-list-retry" onClick={reload}>
                {t("panel.memory.retry")}
              </Button>
            }
          />
        )
      ) : (
        <>
          <section className={css.statsGrid} data-testid="memory-stats">
            <div className={css.stat}>
              <span className={css.statLabel}>
                {t("panel.memory.stats.total", { n: summary.total })}
              </span>
              <span className={css.statValue} data-testid="memory-stat-total">
                {summary.total}
              </span>
            </div>
            <div className={css.stat}>
              <span className={css.statLabel}>
                {t("panel.memory.stats.enabled", { n: summary.enabled })}
              </span>
              <span className={css.statValue} data-testid="memory-stat-enabled">
                {summary.enabled}
              </span>
            </div>
            <div className={css.stat}>
              <span className={css.statLabel}>
                {t("panel.memory.stats.disabled", { n: summary.disabled })}
              </span>
              <span className={css.statValue} data-testid="memory-stat-disabled">
                {summary.disabled}
              </span>
            </div>
            <div className={css.stat}>
              <span className={css.statLabel}>
                {t("panel.memory.stats.tags", { n: summary.tags })}
              </span>
              <span className={css.statValue} data-testid="memory-stat-tags">
                {summary.tags}
              </span>
            </div>
          </section>

          <div className={css.toolbar}>
            <Input
              className={css.toolbarGrow ?? ""}
              data-testid="memory-filter-input"
              value={filterText}
              placeholder={t("panel.memory.list.filterPlaceholder")}
              onChange={(event) => setFilterText(event.target.value)}
            />
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} />}
              data-testid="memory-new"
              disabled={readOnly || saving}
              onClick={openNew}
            >
              {t("panel.memory.list.new")}
            </Button>
            <Button size="sm" variant="outline" data-testid="memory-refresh" onClick={reload}>
              {t("panel.memory.refresh")}
            </Button>
          </div>

          {tagCounts.length > 0 ? (
            <div className={css.tagFilter} data-testid="memory-tag-filter">
              <span className={css.label}>{t("panel.memory.list.filterTag")}</span>
              <Button
                size="sm"
                variant={activeTag === null ? "primary" : "outline"}
                data-testid="memory-tag-all"
                aria-pressed={activeTag === null}
                onClick={() => setActiveTag(null)}
              >
                {t("panel.memory.list.filterAll")}
              </Button>
              {tagCounts.map((tc) => (
                <Button
                  key={tc.tag}
                  size="sm"
                  variant={activeTag === tc.tag ? "primary" : "outline"}
                  data-testid={`memory-tag-${tc.tag}`}
                  aria-pressed={activeTag === tc.tag}
                  onClick={() => setActiveTag((cur) => (cur === tc.tag ? null : tc.tag))}
                >
                  {tc.tag} ({tc.count})
                </Button>
              ))}
            </div>
          ) : null}

          {editor !== null ? (
            <form
              className={css.card}
              data-testid="memory-editor"
              data-mode={editor.mode}
              onSubmit={(event) => {
                event.preventDefault();
                void submitEditor();
              }}
            >
              <div className={css.sectionHeader}>
                <h3 className={css.cardTitle} data-testid="memory-editor-title">
                  {editor.mode === "edit"
                    ? t("panel.memory.list.editTitle")
                    : t("panel.memory.list.newTitle")}
                </h3>
                {editor.mode === "edit" ? (
                  <span className={css.rowSub} data-testid="memory-editor-id">
                    {t("panel.memory.list.recordId", { id: editor.item.id })}
                  </span>
                ) : null}
              </div>
              <div className={css.formGrid}>
                <div className={`${css.field} ${css.fieldWide}`}>
                  <label className={css.label} htmlFor="memory-editor-content">
                    {t("panel.memory.list.content")}
                  </label>
                  <textarea
                    id="memory-editor-content"
                    className={css.textarea}
                    data-testid="memory-editor-content"
                    value={content}
                    placeholder={t("panel.memory.list.contentPlaceholder")}
                    onChange={(event) => setContent(event.target.value)}
                  />
                </div>
                <div className={css.field}>
                  <label className={css.label} htmlFor="memory-editor-tags">
                    {t("panel.memory.list.tags")}
                  </label>
                  <Input
                    id="memory-editor-tags"
                    data-testid="memory-editor-tags"
                    value={tagsText}
                    placeholder={t("panel.memory.list.tagsPlaceholder")}
                    onChange={(event) => setTagsText(event.target.value)}
                  />
                </div>
                <div className={css.field}>
                  <label className={css.label} htmlFor="memory-editor-weight">
                    {t("panel.memory.list.weight")}
                  </label>
                  <Input
                    id="memory-editor-weight"
                    data-testid="memory-editor-weight"
                    inputMode="decimal"
                    value={weightText}
                    onChange={(event) => setWeightText(event.target.value)}
                  />
                  <span className={css.hint}>{t("panel.memory.list.weightHint")}</span>
                </div>
                <div className={`${css.field} ${css.fieldWide}`}>
                  <span className={css.label}>{t("panel.memory.list.enabled")}</span>
                  <span data-testid="memory-editor-enabled">
                    <Switch
                      checked={enabled}
                      onChange={setEnabled}
                      label={t("panel.memory.list.toggleLabel")}
                      disabled={readOnly}
                    />
                  </span>
                </div>
              </div>
              {formError !== null ? (
                <p className={css.formError} data-testid="memory-editor-error" role="alert">
                  {formError}
                </p>
              ) : null}
              <div className={css.formActions}>
                <Button
                  size="sm"
                  variant="primary"
                  type="submit"
                  data-testid="memory-editor-save"
                  disabled={saving || readOnly}
                >
                  {t("panel.memory.save")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="memory-editor-cancel"
                  onClick={closeEditor}
                >
                  {t("panel.memory.cancel")}
                </Button>
              </div>
            </form>
          ) : null}

          {memories.length === 0 ? (
            <div className={css.emptyBox} data-testid="memory-empty">
              <strong>{t("panel.memory.list.empty.title")}</strong>
              <span>{t("panel.memory.list.empty.desc")}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className={css.emptyBox} data-testid="memory-empty-filtered">
              {t("panel.memory.list.emptyFiltered")}
            </div>
          ) : (
            <ul className={css.list} data-testid="memory-list">
              {filtered.map((item) => {
                const confirming = pendingDelete === item.id;
                return (
                  <li key={item.id} className={css.row} data-testid={`memory-item-${item.id}`}>
                    <div className={css.rowMain}>
                      <p className={css.rowContent} data-testid={`memory-item-content-${item.id}`}>
                        {item.content}
                      </p>
                      <div className={css.rowTitleLine} data-testid={`memory-item-tags-${item.id}`}>
                        {item.tags.length === 0 ? (
                          <span className={css.rowSub}>{t("panel.memory.list.noTags")}</span>
                        ) : (
                          item.tags.map((tag) => (
                            <span key={tag} data-testid={`memory-item-tag-${item.id}-${tag}`}>
                              <Tag tone="outline">{tag}</Tag>
                            </span>
                          ))
                        )}
                      </div>
                      <span className={css.rowSub} data-testid={`memory-item-meta-${item.id}`}>
                        {t("panel.memory.list.recordId", { id: item.id })} ·{" "}
                        {t("panel.memory.list.weightShort", { w: logic.formatWeight(item.weight) })}{" "}
                        ·{" "}
                        {t("panel.memory.list.updatedAt", {
                          time: logic.formatTime(item.updatedAt),
                        })}
                      </span>
                      <span className={css.rowTitleLine}>
                        <Tag tone={item.enabled ? "success" : "neutral"}>
                          {item.enabled
                            ? t("panel.memory.list.enabled")
                            : t("panel.memory.list.disabled")}
                        </Tag>
                        <span data-testid={`memory-item-embed-${item.id}`}>
                          <Tag tone={item.hasEmbedding ? "success" : "warning"}>
                            {item.hasEmbedding
                              ? t("panel.memory.list.hasEmbedding")
                              : t("panel.memory.list.noEmbedding")}
                          </Tag>
                        </span>
                      </span>
                    </div>
                    <div className={css.rowActions}>
                      <span data-testid={`memory-switch-${item.id}`}>
                        <Switch
                          checked={item.enabled}
                          onChange={() => {
                            void toggleEnabled(item);
                          }}
                          label={t("panel.memory.list.toggleLabel")}
                          disabled={readOnly || busyId === item.id}
                        />
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        data-testid={`memory-edit-${item.id}`}
                        disabled={readOnly || saving}
                        onClick={() => openEdit(item)}
                      >
                        {t("panel.memory.edit")}
                      </Button>
                      {confirming ? (
                        <>
                          <Button
                            size="sm"
                            variant="primary"
                            data-testid={`memory-delete-confirm-${item.id}`}
                            disabled={readOnly || busyId === item.id}
                            onClick={() => {
                              void confirmDelete(item);
                            }}
                          >
                            {t("panel.memory.list.deleteConfirm")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            data-testid={`memory-delete-cancel-${item.id}`}
                            onClick={() => setPendingDelete(null)}
                          >
                            {t("panel.memory.cancel")}
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid={`memory-delete-${item.id}`}
                          disabled={readOnly || busyId === item.id}
                          onClick={() => setPendingDelete(item.id)}
                        >
                          {t("panel.memory.delete")}
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <section className={css.card} data-testid="memory-source">
            <div className={css.sectionHeader}>
              <h3 className={css.cardTitle}>{t("panel.memory.source.title")}</h3>
              <Button
                size="sm"
                variant="outline"
                data-testid="memory-reembed"
                disabled={readOnly || reembedding}
                onClick={() => {
                  void runReembed();
                }}
              >
                {t("panel.memory.reembed.button")}
              </Button>
            </div>
            <p className={css.hint} data-testid="memory-source-desc">
              {t("panel.memory.source.desc")}
            </p>
            <p className={css.hint} data-testid="memory-source-embedding">
              {t("panel.memory.source.embedding")}
            </p>
          </section>
        </>
      )}
    </div>
  );
}
