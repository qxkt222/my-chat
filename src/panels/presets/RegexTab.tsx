// panels/presets/RegexTab.tsx — 「正则」页签：mychat_settings.regex_rules（经 presets ns）读写与预览。
// 复用 lib/regex-format（RegexRule / applyRegexRules / BUILTIN_REGEX_RULES）与 lib/regex-import（酒馆套件）。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pencil, Plus, RefreshCw, Save, Sparkles, Trash2, Upload, Wand2, X } from "lucide-react";
import { Button, Checkbox, Input, Switch, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import type { RegexRule } from "@/lib/regex-format";
import * as api from "./api";
import * as logic from "./logic";
import css from "./presets.module.css";
import type { PresetsT } from "./i18n";

interface RegexTabProps {
  kernel: KernelClient;
  t: PresetsT;
}

type Notice = { kind: "ok" | "error" | "info"; text: string } | null;

interface EditorState {
  draft: logic.RegexDraft;
  existing: RegexRule | null;
}

const EMPTY_DRAFT: logic.RegexDraft = {
  name: "",
  pattern: "",
  flags: "g",
  replacement: "",
  enabled: true,
  display: true,
  prompt: false,
};

export function RegexTab({ kernel, t }: RegexTabProps): ReactNode {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState("");
  const [rules, setRules] = useState<RegexRule[]>([]);
  const [readOnly, setReadOnly] = useState<string | null>(null);
  const [parseWarning, setParseWarning] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [previewInput, setPreviewInput] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const [nonce, setNonce] = useState(0);

  // 拉取 regex_rules 设置：promise 回调里回填（effect 内不直接同步 setState）。
  useEffect(() => {
    let stale = false;
    const mine = ++seq.current;
    api.getSetting(kernel, "regex_rules").then(
      (view) => {
        if (stale || seq.current !== mine) return;
        if (view.kind === "secret" || view.kind === "moved") {
          setRules([]);
          setParseWarning(false);
          setReadOnly(view.kind === "secret" ? "secret" : (view.to ?? "moved"));
          setStatus("ready");
          return;
        }
        setReadOnly(null);
        const parsed = logic.parseRegexRulesDetailed(view.kind === "plain" ? view.value : null);
        setRules(parsed.rules);
        setParseWarning(parsed.error !== null);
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

  /** 用户触发（刷新/重试）：立即进入 loading 再重跑 effect。 */
  const reload = useCallback((): void => {
    setStatus("loading");
    setNotice(null);
    setNonce((n) => n + 1);
  }, []);

  const persist = async (next: RegexRule[], successText: string): Promise<boolean> => {
    setBusy(true);
    try {
      await api.putSetting(kernel, "regex_rules", logic.serializeRegexRules(next));
      setRules(next);
      setParseWarning(false);
      setNotice({ kind: "ok", text: successText });
      return true;
    } catch (err) {
      setNotice({
        kind: "error",
        text: t("panel.presets.actionFailed", { message: api.describeError(err) }),
      });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const enabledCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);
  const preview = useMemo(() => logic.previewRegex(previewInput, rules), [previewInput, rules]);

  const openNew = (): void => {
    setPendingDelete(null);
    setFormError(null);
    setNotice(null);
    setEditor({ draft: { ...EMPTY_DRAFT }, existing: null });
  };

  const openEdit = (rule: RegexRule): void => {
    setPendingDelete(null);
    setFormError(null);
    setNotice(null);
    setEditor({ draft: logic.draftFromRule(rule), existing: rule });
  };

  const patchDraft = (patch: Partial<logic.RegexDraft>): void => {
    setEditor((prev) => (prev === null ? prev : { ...prev, draft: { ...prev.draft, ...patch } }));
  };

  const saveEditor = async (): Promise<void> => {
    if (editor === null) return;
    const validation = logic.validateRegexDraft(editor.draft);
    if (validation.pattern !== null) {
      setFormError(
        validation.pattern === "required"
          ? t("panel.presets.regex.needPattern")
          : t("panel.presets.regex.badPattern")
      );
      return;
    }
    setFormError(null);
    const rule = logic.ruleFromDraft(editor.draft, editor.existing ?? undefined);
    const next = logic.mergeRules(rules, [rule]);
    const ok = await persist(next, t("panel.presets.regex.saved"));
    if (ok) setEditor(null);
  };

  const toggle = async (rule: RegexRule): Promise<void> => {
    if (readOnly !== null || busy) return;
    await persist(logic.toggleRule(rules, rule.id), t("panel.presets.regex.saved"));
  };

  const confirmDelete = async (id: string): Promise<void> => {
    setPendingDelete(null);
    const ok = await persist(logic.removeRule(rules, id), t("panel.presets.regex.deleted"));
    if (ok && editor?.existing?.id === id) setEditor(null);
  };

  const addBuiltins = async (): Promise<void> => {
    const merged = logic.mergeBuiltinRules(rules);
    if (merged.added === 0) {
      setNotice({ kind: "info", text: t("panel.presets.regex.builtinPresent") });
      return;
    }
    await persist(merged.rules, t("panel.presets.regex.builtinAdded", { n: merged.added }));
  };

  const runImport = async (): Promise<void> => {
    if (importText.trim() === "") {
      setNotice({ kind: "error", text: t("panel.presets.regex.importEmpty") });
      return;
    }
    const result = logic.interpretRegexSuite(importText);
    if (result === null) {
      setNotice({ kind: "error", text: t("panel.presets.regex.importInvalid") });
      return;
    }
    if (result.rules.length === 0) {
      setNotice({ kind: "error", text: t("panel.presets.regex.importNothing") });
      return;
    }
    const merged = logic.mergeRules(rules, result.rules);
    const ok = await persist(
      merged,
      t("panel.presets.regex.imported", {
        n: result.rules.length,
        display: result.displayCount,
        prompt: result.promptCount,
      })
    );
    if (ok) {
      setImportText("");
      setImportOpen(false);
    }
  };

  const locked = readOnly !== null;

  return (
    <div className={css.body} data-testid="presets-regex-tab">
      <div className={css.toolbar}>
        <p className={css.hint}>{t("panel.presets.regex.hint")}</p>
        <span className={css.count} data-testid="presets-regex-count">
          {t("panel.presets.regex.count", { n: rules.length, on: enabledCount })}
        </span>
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw size={14} />}
          onClick={reload}
          disabled={busy || status === "loading"}
          data-testid="presets-regex-refresh"
        >
          {t("panel.presets.refresh")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Plus size={14} />}
          onClick={openNew}
          disabled={busy || locked}
          data-testid="presets-regex-new"
        >
          {t("panel.presets.regex.new")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          icon={<Sparkles size={14} />}
          onClick={() => {
            void addBuiltins();
          }}
          disabled={busy || locked}
          data-testid="presets-regex-builtin"
        >
          {t("panel.presets.regex.builtin")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          icon={<Upload size={14} />}
          onClick={() => {
            setImportOpen((v) => !v);
            setNotice(null);
          }}
          disabled={busy || locked}
          data-testid="presets-regex-import-toggle"
        >
          {t("panel.presets.regex.import")}
        </Button>
      </div>

      {readOnly !== null && (
        <div
          className={css.notice}
          data-kind="info"
          role="status"
          data-testid="presets-regex-readonly"
        >
          <span>{t("panel.presets.regex.readonly", { reason: readOnly })}</span>
        </div>
      )}

      {parseWarning && (
        <div
          className={css.notice}
          data-kind="info"
          role="status"
          data-testid="presets-regex-parse-warning"
        >
          <span>{t("panel.presets.regex.parseReset")}</span>
        </div>
      )}

      {notice !== null && (
        <div
          className={css.notice}
          data-kind={notice.kind}
          role="status"
          data-testid="presets-regex-notice"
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

      {importOpen && !locked && (
        <section className={css.card} data-testid="presets-regex-import-panel">
          <h3 className={css.cardTitle}>{t("panel.presets.regex.importTitle")}</h3>
          <p className={css.hint}>{t("panel.presets.regex.importHint")}</p>
          <textarea
            className={css.textarea}
            rows={8}
            aria-label={t("panel.presets.regex.importTitle")}
            placeholder={t("panel.presets.regex.importPlaceholder")}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            data-testid="presets-regex-import-text"
          />
          <div className={css.formActions}>
            <Button
              size="sm"
              variant="primary"
              icon={<Upload size={14} />}
              onClick={() => {
                void runImport();
              }}
              disabled={busy}
              data-testid="presets-regex-import-run"
            >
              {t("panel.presets.regex.importAction")}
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

      {editor !== null && !locked && (
        <section className={css.card} data-testid="presets-regex-editor">
          <h3 className={css.cardTitle}>
            {editor.existing === null
              ? t("panel.presets.regex.newTitle")
              : t("panel.presets.regex.editTitle")}
          </h3>
          <div className={css.formGrid}>
            <div className={css.field}>
              <span className={css.label}>{t("panel.presets.regex.name")}</span>
              <Input
                value={editor.draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
                placeholder={t("panel.presets.regex.namePlaceholder")}
                aria-label={t("panel.presets.regex.name")}
                data-testid="regex-edit-name"
              />
            </div>
            <div className={css.field}>
              <span className={css.label}>{t("panel.presets.regex.flags")}</span>
              <Input
                value={editor.draft.flags}
                onChange={(e) => patchDraft({ flags: e.target.value })}
                placeholder={t("panel.presets.regex.flagsPlaceholder")}
                aria-label={t("panel.presets.regex.flags")}
                data-testid="regex-edit-flags"
              />
            </div>
            <div className={`${css.field} ${css.fieldWide}`}>
              <span className={css.label}>{t("panel.presets.regex.pattern")}</span>
              <Input
                value={editor.draft.pattern}
                onChange={(e) => patchDraft({ pattern: e.target.value })}
                placeholder={t("panel.presets.regex.patternPlaceholder")}
                aria-label={t("panel.presets.regex.pattern")}
                data-testid="regex-edit-pattern"
              />
            </div>
            <div className={`${css.field} ${css.fieldWide}`}>
              <span className={css.label}>{t("panel.presets.regex.replacement")}</span>
              <Input
                value={editor.draft.replacement}
                onChange={(e) => patchDraft({ replacement: e.target.value })}
                placeholder={t("panel.presets.regex.replacementPlaceholder")}
                aria-label={t("panel.presets.regex.replacement")}
                data-testid="regex-edit-replacement"
              />
            </div>
            <div className={`${css.field} ${css.fieldWide}`}>
              <span className={css.label}>{t("panel.presets.regex.placement")}</span>
              <div className={css.checks}>
                <Checkbox
                  checked={editor.draft.display}
                  onChange={(next) => patchDraft({ display: next })}
                  label={t("panel.presets.regex.placementDisplay")}
                />
                <Checkbox
                  checked={editor.draft.prompt}
                  onChange={(next) => patchDraft({ prompt: next })}
                  label={t("panel.presets.regex.placementPrompt")}
                />
                <Checkbox
                  checked={editor.draft.enabled}
                  onChange={(next) => patchDraft({ enabled: next })}
                  label={t("panel.presets.regex.enabled")}
                />
              </div>
            </div>
          </div>
          {formError !== null && (
            <p className={css.formError} role="alert" data-testid="regex-edit-error">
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
              data-testid="regex-edit-save"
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
              data-testid="regex-edit-cancel"
            >
              {t("panel.presets.cancel")}
            </Button>
          </div>
        </section>
      )}

      {status === "loading" && (
        <LoadingState label={t("panel.presets.loading")} testId="presets-regex-loading" />
      )}

      {status === "error" && (
        <ErrorState
          title={t("panel.presets.loadFailed")}
          message={loadError}
          testId="presets-regex-error"
          actions={
            <Button size="sm" variant="outline" onClick={reload}>
              {t("panel.presets.retry")}
            </Button>
          }
        />
      )}

      {status === "ready" && rules.length === 0 && (
        <EmptyState
          icon={<Wand2 size={20} />}
          title={t("panel.presets.regex.empty")}
          description={t("panel.presets.regex.emptyHint")}
          testId="presets-regex-empty"
        />
      )}

      {status === "ready" && rules.length > 0 && (
        <ul className={css.list} data-testid="presets-regex-list">
          {rules.map((rule) => {
            const where = logic.placementOf(rule);
            const confirming = pendingDelete === rule.id;
            return (
              <li key={rule.id} className={css.row} data-testid={`regex-row-${rule.id}`}>
                <div className={css.rowMain}>
                  <div className={css.rowTitleLine}>
                    <span className={css.rowTitle}>{rule.name || rule.id}</span>
                    <Tag tone={rule.enabled ? "success" : "outline"}>
                      {rule.enabled
                        ? t("panel.presets.prompts.enabledBadge")
                        : t("panel.presets.prompts.disabledBadge")}
                    </Tag>
                    {logic.isBuiltinRule(rule) && (
                      <Tag tone="info">{t("panel.presets.regex.builtinTag")}</Tag>
                    )}
                    {where.display && (
                      <Tag tone="neutral">{t("panel.presets.regex.displayTag")}</Tag>
                    )}
                    {where.prompt && <Tag tone="warning">{t("panel.presets.regex.promptTag")}</Tag>}
                  </div>
                  <code className={css.code}>
                    /{rule.pattern}/{rule.flags ?? "g"}
                  </code>
                  {rule.replacement !== "" && (
                    <span className={css.rowSub}>→ {rule.replacement}</span>
                  )}
                </div>
                <div className={css.rowActions}>
                  <Switch
                    checked={rule.enabled}
                    onChange={() => {
                      void toggle(rule);
                    }}
                    label={t("panel.presets.regex.toggle", { name: rule.name || rule.id })}
                    disabled={busy || locked}
                  />
                  <Button
                    size="sm"
                    variant="toolbar"
                    icon={<Pencil size={14} />}
                    onClick={() => openEdit(rule)}
                    disabled={busy || locked}
                    aria-label={t("panel.presets.regex.editAction", { name: rule.name || rule.id })}
                    data-testid={`regex-edit-${rule.id}`}
                  >
                    {t("panel.presets.edit")}
                  </Button>
                  {confirming ? (
                    <>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          void confirmDelete(rule.id);
                        }}
                        disabled={busy}
                        data-testid={`regex-delete-confirm-${rule.id}`}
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
                        setPendingDelete(rule.id);
                      }}
                      disabled={busy || locked}
                      aria-label={t("panel.presets.regex.deleteAction", {
                        name: rule.name || rule.id,
                      })}
                      data-testid={`regex-delete-${rule.id}`}
                    >
                      {t("panel.presets.delete")}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {status === "ready" && (
        <section className={css.card} data-testid="presets-regex-preview">
          <h3 className={css.cardTitle}>{t("panel.presets.regex.previewTitle")}</h3>
          <div className={css.previewGrid}>
            <div className={css.field}>
              <span className={css.label}>{t("panel.presets.regex.previewInput")}</span>
              <textarea
                className={css.textarea}
                rows={4}
                aria-label={t("panel.presets.regex.previewInputLabel")}
                value={previewInput}
                onChange={(e) => setPreviewInput(e.target.value)}
                data-testid="regex-preview-input"
              />
            </div>
            <div className={css.field}>
              <span className={css.label}>{t("panel.presets.regex.previewResult")}</span>
              <pre className={css.previewOut} data-testid="regex-preview-result">
                {previewInput === "" ? t("panel.presets.regex.previewEmpty") : preview}
              </pre>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
