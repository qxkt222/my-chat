// panels/presets/PromptTab.tsx — 「提示词」页签：v6/files/presets/*.json 预设文件管理。
// 数据源：presets/listPresetFiles · readPresetFile · writePresetFile · deletePresetFile（W5-C）。
// 功能：检索 / 新建 / 结构化编辑 / 启用开关 / 删除（两步确认）/ 粘贴或选文件导入酒馆预设。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, FileText, Pencil, Plus, RefreshCw, Save, Trash2, Upload, X } from "lucide-react";
import { Button, Checkbox, Input, SearchField, Switch, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { PanelHostApi } from "@/host/types";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import css from "./presets.module.css";
import type { PresetsT } from "./i18n";

interface PromptTabProps {
  kernel: KernelClient;
  host: PanelHostApi;
  t: PresetsT;
}

type Notice = { kind: "ok" | "error" | "info"; text: string } | null;

type EditorState =
  | { mode: "new"; fields: logic.PresetFields }
  | { mode: "edit-structured"; fileName: string; original: string; fields: logic.PresetFields }
  | { mode: "edit-raw"; fileName: string; text: string };

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function PromptTab({ kernel, host, t }: PromptTabProps): ReactNode {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [list, setList] = useState<api.PresetFileList | null>(null);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const seq = useRef(0);
  const [nonce, setNonce] = useState(0);

  // 拉取列表：promise 回调里回填（react-hooks 规则允许 effect 内异步回调 setState）。
  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    api.listPresetFiles(kernel).then(
      (res) => {
        if (stale || seq.current !== mine) return;
        setList(res);
        setStatus("ready");
      },
      (err: unknown) => {
        if (stale || seq.current !== mine) return;
        setLoadError(api.describeError(err));
        setStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  /** 用户触发（刷新/重试/写后重载）：重跑 effect（刷新/重试先显示 loading）。 */
  const reload = useCallback((): void => {
    setStatus("loading");
    setNonce((n) => n + 1);
  }, []);

  const refetch = useCallback((): void => {
    setNonce((n) => n + 1);
  }, []);

  const files = useMemo(() => list?.files ?? [], [list]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return files;
    return files.filter((f) =>
      [f.name, f.summary?.name ?? "", f.summary?.description ?? "", f.summary?.group ?? ""].some(
        (v) => v.toLowerCase().includes(q)
      )
    );
  }, [files, query]);

  const openNew = (): void => {
    setPendingDelete(null);
    setFormError(null);
    setNotice(null);
    setEditor({
      mode: "new",
      fields: { name: "", description: "", template: "", enabled: false },
    });
  };

  const openEdit = async (file: api.PresetFileEntry): Promise<void> => {
    setPendingDelete(null);
    setFormError(null);
    setNotice(null);
    setBusy(true);
    try {
      const read = await api.readPresetFile(kernel, file.name);
      const fields = logic.presetFieldsFromContent(read.content);
      if (fields !== null) {
        setEditor({
          mode: "edit-structured",
          fileName: read.name,
          original: read.content,
          fields,
        });
      } else {
        setEditor({ mode: "edit-raw", fileName: read.name, text: read.content });
      }
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.presets.prompts.readFailed", { message: api.describeError(err) }),
      });
    } finally {
      setBusy(false);
    }
  };

  const saveEditor = async (): Promise<void> => {
    if (editor === null) return;
    setFormError(null);
    if (editor.mode === "edit-raw") {
      try {
        JSON.parse(editor.text);
      } catch (err) {
        setFormError(
          t("panel.presets.prompts.invalidJson", {
            message: err instanceof Error ? err.message : String(err),
          })
        );
        return;
      }
      setBusy(true);
      try {
        await api.writePresetFile(kernel, editor.fileName, editor.text);
        setEditor(null);
        setNotice({ kind: "ok", text: t("panel.presets.prompts.saved") });
        refetch();
      } catch (err) {
        setFormError(t("panel.presets.actionFailed", { message: api.describeError(err) }));
      } finally {
        setBusy(false);
      }
      return;
    }

    const { fields } = editor;
    if (fields.name.trim() === "") {
      setFormError(t("panel.presets.prompts.needName"));
      return;
    }
    if (fields.template.trim() === "") {
      setFormError(t("panel.presets.prompts.needTemplate"));
      return;
    }
    let fileName: string;
    let content: string | null;
    if (editor.mode === "new") {
      fileName = logic.slugifyPresetName(fields.name);
      if (!logic.isValidPresetFileName(fileName)) {
        setFormError(t("panel.presets.prompts.invalidFileName"));
        return;
      }
      content = JSON.stringify(logic.createPresetObject(fields), null, 2);
    } else {
      fileName = editor.fileName;
      content = logic.mergePresetContent(editor.original, fields);
      if (content === null) {
        setFormError(t("panel.presets.prompts.rawHint"));
        return;
      }
    }
    setBusy(true);
    try {
      await api.writePresetFile(kernel, fileName, content);
      setEditor(null);
      setNotice({ kind: "ok", text: t("panel.presets.prompts.saved") });
      refetch();
    } catch (err) {
      setFormError(t("panel.presets.actionFailed", { message: api.describeError(err) }));
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (file: api.PresetFileEntry): Promise<void> => {
    if (file.kind === "roster-index" || busy) return;
    setNotice(null);
    setBusy(true);
    try {
      const read = await api.readPresetFile(kernel, file.name);
      let parsed: unknown;
      try {
        parsed = JSON.parse(read.content);
      } catch (err) {
        setNotice({
          kind: "error",
          text: t("panel.presets.prompts.invalidJson", {
            message: err instanceof Error ? err.message : String(err),
          }),
        });
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        setNotice({ kind: "error", text: t("panel.presets.prompts.importInvalid") });
        return;
      }
      const next = {
        ...(parsed as Record<string, unknown>),
        enabled: !(file.summary?.enabled === true),
      };
      await api.writePresetFile(kernel, file.name, JSON.stringify(next, null, 2));
      refetch();
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.presets.actionFailed", { message: api.describeError(err) }),
      });
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async (name: string): Promise<void> => {
    setPendingDelete(null);
    setBusy(true);
    setNotice(null);
    try {
      await api.deletePresetFile(kernel, name);
      if (editor !== null && editor.mode !== "new" && editor.fileName === name) setEditor(null);
      setNotice({ kind: "ok", text: t("panel.presets.prompts.deleted") });
      refetch();
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.presets.actionFailed", { message: api.describeError(err) }),
      });
    } finally {
      setBusy(false);
    }
  };

  const runImport = async (raw: string): Promise<void> => {
    if (raw.trim() === "") {
      setNotice({ kind: "error", text: t("panel.presets.prompts.importEmpty") });
      return;
    }
    const interp = logic.interpretImport(raw);
    if (interp.kind === "regex") {
      setNotice({ kind: "info", text: t("panel.presets.prompts.importedRegex") });
      return;
    }
    if (interp.kind === "invalid") {
      setNotice({ kind: "error", text: t("panel.presets.prompts.importInvalid") });
      return;
    }
    setBusy(true);
    try {
      for (const preset of interp.presets) {
        const candidate = `${preset.id}.json`;
        const fileName = logic.isValidPresetFileName(candidate)
          ? candidate
          : logic.slugifyPresetName(preset.id);
        await api.writePresetFile(kernel, fileName, JSON.stringify(preset, null, 2));
      }
      setImportText("");
      setImportOpen(false);
      setNotice({
        kind: "ok",
        text: t("panel.presets.prompts.imported", { n: interp.presets.length }),
      });
      refetch();
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.presets.actionFailed", { message: api.describeError(err) }),
      });
    } finally {
      setBusy(false);
    }
  };

  const importFromFile = async (): Promise<void> => {
    try {
      const path = await host.dialog.openFile({
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (path === "") return;
      const raw = await host.fs.readText(path);
      await runImport(raw);
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.presets.prompts.pickFailed", { message: api.describeError(err) }),
      });
    }
  };

  const patchFields = (patch: Partial<logic.PresetFields>): void => {
    setEditor((prev) => {
      if (prev === null || prev.mode === "edit-raw") return prev;
      return { ...prev, fields: { ...prev.fields, ...patch } };
    });
  };

  return (
    <div className={css.body} data-testid="presets-prompts-tab">
      <div className={css.toolbar}>
        <SearchField
          className={css.toolbarGrow}
          placeholder={t("panel.presets.prompts.searchPlaceholder")}
          aria-label={t("panel.presets.prompts.searchLabel")}
          value={query}
          onChange={setQuery}
          onClear={() => {
            setQuery("");
          }}
          clearLabel={t("panel.presets.close")}
        />
        <span className={css.count} data-testid="presets-prompts-count">
          {t("panel.presets.prompts.count", { n: files.length })}
        </span>
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw size={14} />}
          onClick={reload}
          disabled={busy || status === "loading"}
          data-testid="presets-prompts-refresh"
        >
          {t("panel.presets.refresh")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Plus size={14} />}
          onClick={openNew}
          disabled={busy}
          data-testid="presets-prompts-new"
        >
          {t("panel.presets.new")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          icon={<Upload size={14} />}
          onClick={() => {
            setImportOpen((v) => !v);
            setNotice(null);
          }}
          disabled={busy}
          data-testid="presets-prompts-import-toggle"
        >
          {t("panel.presets.prompts.import")}
        </Button>
      </div>

      {notice !== null && (
        <div
          className={css.notice}
          data-kind={notice.kind}
          role="status"
          data-testid="presets-prompts-notice"
        >
          <span>{notice.text}</span>
          <Button
            size="sm"
            variant="toolbar"
            onClick={() => setNotice(null)}
            aria-label={t("panel.presets.close")}
          >
            <X size={14} />
          </Button>
        </div>
      )}

      {importOpen && (
        <section className={css.card} data-testid="presets-prompts-import-panel">
          <h3 className={css.cardTitle}>{t("panel.presets.prompts.importTitle")}</h3>
          <p className={css.hint}>{t("panel.presets.prompts.importHint")}</p>
          <div className={css.field}>
            <textarea
              className={css.textarea}
              rows={8}
              aria-label={t("panel.presets.prompts.importTitle")}
              placeholder={t("panel.presets.prompts.importPlaceholder")}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              data-testid="presets-prompts-import-text"
            />
          </div>
          <div className={css.formActions}>
            <Button
              size="sm"
              variant="primary"
              icon={<Download size={14} />}
              onClick={() => {
                void runImport(importText);
              }}
              disabled={busy}
              data-testid="presets-prompts-import-run"
            >
              {t("panel.presets.prompts.importAction")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon={<FileText size={14} />}
              onClick={() => {
                void importFromFile();
              }}
              disabled={busy}
              data-testid="presets-prompts-import-file"
            >
              {t("panel.presets.prompts.importFile")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setImportOpen(false);
              }}
            >
              {t("panel.presets.cancel")}
            </Button>
          </div>
        </section>
      )}

      {editor !== null && editor.mode !== "new" && (
        <section className={css.card} data-testid="presets-prompts-editor">
          <h3 className={css.cardTitle}>
            {t("panel.presets.prompts.editTitle", { name: editor.fileName })}
          </h3>
          {editor.mode === "edit-structured" ? (
            <div className={css.formGrid}>
              <div className={css.field}>
                <span className={css.label}>{t("panel.presets.prompts.name")}</span>
                <Input
                  value={editor.fields.name}
                  onChange={(e) => patchFields({ name: e.target.value })}
                  aria-label={t("panel.presets.prompts.name")}
                  data-testid="presets-edit-name"
                />
              </div>
              <div className={css.field}>
                <span className={css.label}>{t("panel.presets.prompts.description")}</span>
                <Input
                  value={editor.fields.description}
                  onChange={(e) => patchFields({ description: e.target.value })}
                  placeholder={t("panel.presets.prompts.descriptionPlaceholder")}
                  aria-label={t("panel.presets.prompts.description")}
                  data-testid="presets-edit-description"
                />
              </div>
              <div className={`${css.field} ${css.fieldWide}`}>
                <span className={css.label}>{t("panel.presets.prompts.template")}</span>
                <textarea
                  className={css.textarea}
                  rows={8}
                  value={editor.fields.template}
                  onChange={(e) => patchFields({ template: e.target.value })}
                  aria-label={t("panel.presets.prompts.template")}
                  data-testid="presets-edit-template"
                />
              </div>
              <div className={`${css.field} ${css.fieldWide}`}>
                <Checkbox
                  checked={editor.fields.enabled}
                  onChange={(next) => patchFields({ enabled: next })}
                  label={t("panel.presets.prompts.enabled")}
                />
              </div>
            </div>
          ) : (
            <div className={css.field}>
              <span className={css.label}>{t("panel.presets.prompts.rawHint")}</span>
              <textarea
                className={css.textarea}
                rows={12}
                aria-label={t("panel.presets.prompts.saveJson")}
                value={editor.text}
                onChange={(e) => {
                  const text = e.target.value;
                  setEditor((prev) =>
                    prev !== null && prev.mode === "edit-raw" ? { ...prev, text } : prev
                  );
                }}
                data-testid="presets-edit-raw"
              />
            </div>
          )}
          {formError !== null && (
            <p className={css.formError} role="alert" data-testid="presets-edit-error">
              {formError}
            </p>
          )}
          <div className={css.formActions}>
            <Button
              size="sm"
              variant="primary"
              icon={<Save size={14} />}
              onClick={() => {
                void saveEditor();
              }}
              disabled={busy}
              data-testid="presets-edit-save"
            >
              {editor.mode === "edit-raw"
                ? t("panel.presets.prompts.saveJson")
                : t("panel.presets.save")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditor(null);
                setFormError(null);
              }}
              disabled={busy}
              data-testid="presets-edit-cancel"
            >
              {t("panel.presets.cancel")}
            </Button>
          </div>
        </section>
      )}

      {editor !== null && editor.mode === "new" && (
        <section className={css.card} data-testid="presets-prompts-new-form">
          <h3 className={css.cardTitle}>{t("panel.presets.prompts.newTitle")}</h3>
          <p className={css.hint} data-testid="presets-new-filename">
            {t("panel.presets.prompts.fileName", {
              name: logic.slugifyPresetName(editor.fields.name.trim() || "preset"),
            })}
          </p>
          <div className={css.formGrid}>
            <div className={css.field}>
              <span className={css.label}>{t("panel.presets.prompts.name")}</span>
              <Input
                value={editor.fields.name}
                onChange={(e) => patchFields({ name: e.target.value })}
                placeholder={t("panel.presets.prompts.namePlaceholder")}
                aria-label={t("panel.presets.prompts.name")}
                data-testid="presets-new-name"
              />
            </div>
            <div className={css.field}>
              <span className={css.label}>{t("panel.presets.prompts.description")}</span>
              <Input
                value={editor.fields.description}
                onChange={(e) => patchFields({ description: e.target.value })}
                placeholder={t("panel.presets.prompts.descriptionPlaceholder")}
                aria-label={t("panel.presets.prompts.description")}
                data-testid="presets-new-description"
              />
            </div>
            <div className={`${css.field} ${css.fieldWide}`}>
              <span className={css.label}>{t("panel.presets.prompts.template")}</span>
              <textarea
                className={css.textarea}
                rows={8}
                value={editor.fields.template}
                placeholder={t("panel.presets.prompts.templatePlaceholder")}
                onChange={(e) => patchFields({ template: e.target.value })}
                aria-label={t("panel.presets.prompts.template")}
                data-testid="presets-new-template"
              />
            </div>
            <div className={`${css.field} ${css.fieldWide}`}>
              <Checkbox
                checked={editor.fields.enabled}
                onChange={(next) => patchFields({ enabled: next })}
                label={t("panel.presets.prompts.enabled")}
              />
            </div>
          </div>
          {formError !== null && (
            <p className={css.formError} role="alert" data-testid="presets-new-error">
              {formError}
            </p>
          )}
          <div className={css.formActions}>
            <Button
              size="sm"
              variant="primary"
              icon={<Save size={14} />}
              onClick={() => {
                void saveEditor();
              }}
              disabled={busy}
              data-testid="presets-new-save"
            >
              {t("panel.presets.save")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditor(null);
                setFormError(null);
              }}
              disabled={busy}
              data-testid="presets-new-cancel"
            >
              {t("panel.presets.cancel")}
            </Button>
          </div>
        </section>
      )}

      {status === "loading" && list === null && (
        <LoadingState label={t("panel.presets.loading")} testId="presets-prompts-loading" />
      )}

      {status === "error" && (
        <ErrorState
          title={t("panel.presets.loadFailed")}
          message={loadError}
          testId="presets-prompts-error"
          actions={
            <Button size="sm" variant="outline" onClick={reload}>
              {t("panel.presets.retry")}
            </Button>
          }
        />
      )}

      {status === "ready" && files.length === 0 && (
        <EmptyState
          icon={<FileText size={20} />}
          title={t("panel.presets.prompts.empty")}
          description={t("panel.presets.prompts.emptyHint")}
          testId="presets-prompts-empty"
          action={
            <>
              <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={openNew}>
                {t("panel.presets.new")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                icon={<Upload size={14} />}
                onClick={() => {
                  setImportOpen(true);
                }}
              >
                {t("panel.presets.prompts.import")}
              </Button>
            </>
          }
        />
      )}

      {status === "ready" && files.length > 0 && filtered.length === 0 && (
        <EmptyState
          title={t("panel.presets.prompts.noMatch")}
          description={t("panel.presets.prompts.noMatchHint")}
          testId="presets-prompts-no-match"
        />
      )}

      {filtered.length > 0 && (
        <ul className={css.list} data-testid="presets-prompts-list">
          {filtered.map((file) => {
            const isRoster = file.kind === "roster-index";
            const enabled = file.summary?.enabled === true;
            const displayName = file.summary?.name ?? file.name;
            const group = file.summary?.group ?? null;
            const description = file.summary?.description ?? "";
            const confirming = pendingDelete === file.name;
            return (
              <li key={file.name} className={css.row} data-testid={`preset-row-${file.name}`}>
                <div className={css.rowMain}>
                  <div className={css.rowTitleLine}>
                    <span className={css.rowTitle}>{displayName}</span>
                    {isRoster && <Tag tone="info">{t("panel.presets.prompts.rosterBadge")}</Tag>}
                    {!isRoster && (
                      <Tag tone={enabled ? "success" : "outline"}>
                        {enabled
                          ? t("panel.presets.prompts.enabledBadge")
                          : t("panel.presets.prompts.disabledBadge")}
                      </Tag>
                    )}
                    {group !== null && group !== "" && <Tag tone="neutral">{group}</Tag>}
                    {file.parseError && (
                      <Tag tone="danger">{t("panel.presets.prompts.parseError")}</Tag>
                    )}
                  </div>
                  <span className={css.rowSub}>
                    {file.name} · {formatBytes(file.bytes)}
                    {description !== "" ? ` · ${description}` : ""}
                  </span>
                </div>
                <div className={css.rowActions}>
                  {!isRoster && (
                    <Switch
                      checked={enabled}
                      onChange={() => {
                        void toggleEnabled(file);
                      }}
                      label={t("panel.presets.prompts.toggle", { name: displayName })}
                      disabled={busy}
                    />
                  )}
                  <Button
                    size="sm"
                    variant="toolbar"
                    icon={<Pencil size={14} />}
                    onClick={() => {
                      void openEdit(file);
                    }}
                    disabled={busy}
                    aria-label={`${t("panel.presets.edit")} ${displayName}`}
                    data-testid={`preset-edit-${file.name}`}
                  >
                    {t("panel.presets.edit")}
                  </Button>
                  {!isRoster &&
                    (confirming ? (
                      <>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            void confirmDelete(file.name);
                          }}
                          disabled={busy}
                          data-testid={`preset-delete-confirm-${file.name}`}
                        >
                          {t("panel.presets.confirmDelete")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPendingDelete(null);
                          }}
                        >
                          {t("panel.presets.cancel")}
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="toolbar"
                        icon={<Trash2 size={14} />}
                        onClick={() => {
                          setPendingDelete(file.name);
                        }}
                        disabled={busy}
                        aria-label={`${t("panel.presets.delete")} ${displayName}`}
                        data-testid={`preset-delete-${file.name}`}
                      >
                        {t("panel.presets.delete")}
                      </Button>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
