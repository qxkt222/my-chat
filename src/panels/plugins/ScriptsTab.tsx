// panels/plugins/ScriptsTab.tsx — 「脚本」页签：`scripts` ns（docs/script-contract.md）。
// 列表（启停 / 钩子 / 权限徽章）、模板新建 + 源码编辑器（textarea）、保存/删除、测试台（scripts/run）、日志（scripts/logs/clearLogs）。
// 脚本真实执行发生在内核 worker_threads 沙箱；本面板只做 CRUD 与测试台展示。

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Input, Switch, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { JsonObject } from "@/kernel/types";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import type { PluginsT } from "./i18n";
import css from "./plugins.module.css";

export interface ScriptsTabProps {
  kernel: KernelClient;
  t: PluginsT;
}

type Notice = { kind: "ok" | "error" | "info"; text: string } | null;

const SCRIPT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

interface EditorState {
  mode: "new" | "edit";
  originalId: string;
  id: string;
  name: string;
  description: string;
  version: string;
  timeoutMs: string;
  command: string;
  hooks: string[];
  permissions: string[];
  source: string;
}

const DEFAULT_RUN_INPUT = '{"text":"hello"}';

export function ScriptsTab({ kernel, t }: ScriptsTabProps): ReactNode {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [view, setView] = useState<api.ScriptListView>({
    scripts: [],
    total: 0,
    hooks: [],
    permissions: [],
  });
  const [templates, setTemplates] = useState<api.ScriptTemplate[]>([]);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorError, setEditorError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [runScriptId, setRunScriptId] = useState<string | null>(null);
  const [runHook, setRunHook] = useState("");
  const [runInput, setRunInput] = useState(DEFAULT_RUN_INPUT);
  const [runResult, setRunResult] = useState<api.ScriptRunResult | null>(null);
  const [logsFor, setLogsFor] = useState<string | null>(null);
  const [logs, setLogs] = useState<api.ScriptLogEntry[]>([]);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let stale = false;
    Promise.all([api.listScripts(kernel), api.listScriptTemplates(kernel)]).then(
      ([list, tpls]) => {
        if (stale) return;
        setView(list);
        setTemplates(tpls);
        setStatus("ready");
        setLoadError("");
      },
      (err: unknown) => {
        if (stale) return;
        setLoadError(api.describeError(err));
        setStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const refetch = useCallback((): void => {
    setNonce((n) => n + 1);
  }, []);

  const runAction = useCallback(
    async (fn: () => Promise<void>): Promise<void> => {
      setBusy(true);
      try {
        await fn();
      } catch (err) {
        setNotice({
          kind: "error",
          text: t("panel.plugins.actionFailed", { message: api.describeError(err) }),
        });
      } finally {
        setBusy(false);
      }
    },
    [t]
  );

  const openFromTemplate = (tpl: api.ScriptTemplate): void => {
    setEditorError("");
    setNotice(null);
    setEditor({
      mode: "new",
      originalId: "",
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      version: "1.0.0",
      timeoutMs: String(tpl.timeoutMs),
      command: tpl.command ?? "",
      hooks: [...tpl.hooks],
      permissions: [...tpl.permissions],
      source: tpl.source,
    });
  };

  const openEdit = (script: api.ScriptView): void => {
    void runAction(async () => {
      setEditorError("");
      setNotice(null);
      const res = await api.getScript(kernel, script.id);
      const full = res.script;
      if (full === null) throw new Error(`scripts/not-found: ${script.id}`);
      setEditor({
        mode: "edit",
        originalId: full.id,
        id: full.id,
        name: full.name,
        description: full.description,
        version: full.version || "1.0.0",
        timeoutMs: String(full.timeoutMs),
        command: full.command ?? "",
        hooks: [...full.hooks],
        permissions: [...full.permissions],
        source: full.source,
      });
    });
  };

  const toggleInEditor = (field: "hooks" | "permissions", value: string, next: boolean): void => {
    setEditor((prev) => {
      if (prev === null) return prev;
      const set = new Set(prev[field]);
      if (next) set.add(value);
      else set.delete(value);
      return { ...prev, [field]: [...set] };
    });
  };

  const handleSave = (): void => {
    if (editor === null) return;
    const id = editor.id.trim();
    if (!SCRIPT_ID_RE.test(id)) {
      setEditorError(t("panel.plugins.scripts.scriptIdInvalid"));
      return;
    }
    if (editor.name.trim() === "") {
      setEditorError(t("panel.plugins.scripts.nameRequired"));
      return;
    }
    if (editor.hooks.length === 0) {
      setEditorError(t("panel.plugins.scripts.hookRequired"));
      return;
    }
    const timeoutNum = Number(editor.timeoutMs);
    const timeoutMs = Number.isFinite(timeoutNum) ? Math.trunc(timeoutNum) : 2000;
    const manifest: api.ScriptSaveInput["manifest"] = {
      schemaVersion: 1,
      id,
      name: editor.name.trim(),
      version: editor.version.trim() || "1.0.0",
      hooks: editor.hooks,
      permissions: editor.permissions,
      entry: "index.js",
      timeoutMs,
    };
    if (editor.description.trim() !== "") manifest.description = editor.description.trim();
    if (editor.command.trim() !== "") manifest.command = editor.command.trim();
    const input: api.ScriptSaveInput =
      editor.mode === "new" || editor.source.trim() !== ""
        ? { manifest, source: editor.source }
        : { manifest };
    void runAction(async () => {
      setEditorError("");
      const res = await api.saveScript(kernel, input);
      setEditor(null);
      setNotice({
        kind: "ok",
        text: t("panel.plugins.scripts.saved", { name: res.script?.name ?? id }),
      });
      refetch();
    });
  };

  const handleToggleScript = (script: api.ScriptView, next: boolean): void => {
    void runAction(async () => {
      await api.setScriptEnabled(kernel, script.id, next);
      refetch();
    });
  };

  const handleDelete = (script: api.ScriptView): void => {
    setPendingDelete(null);
    void runAction(async () => {
      await api.deleteScript(kernel, script.id);
      setNotice({ kind: "ok", text: t("panel.plugins.scripts.deleted", { name: script.name }) });
      if (runScriptId === script.id) setRunScriptId(null);
      refetch();
    });
  };

  const handleRun = (): void => {
    if (runScriptId === null || runHook === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(runInput.trim() === "" ? "{}" : runInput);
    } catch {
      setNotice({ kind: "error", text: t("panel.plugins.scripts.inputJsonInvalid") });
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      setNotice({ kind: "error", text: t("panel.plugins.scripts.inputJsonInvalid") });
      return;
    }
    const input = parsed as JsonObject;
    void runAction(async () => {
      setRunResult(null);
      const res = await api.runScript(kernel, runScriptId, runHook, input, null);
      setRunResult(res);
      setLogs(await api.listScriptLogs(kernel, runScriptId, { limit: 50 }));
      setLogsFor(runScriptId);
    });
  };

  const handleShowLogs = (id: string): void => {
    void runAction(async () => {
      const entries = await api.listScriptLogs(kernel, id, { limit: 100 });
      setLogs(entries);
      setLogsFor(id);
    });
  };

  const handleClearLogs = (id: string): void => {
    void runAction(async () => {
      await api.clearScriptLogs(kernel, id);
      setLogs([]);
    });
  };

  const allHooks = useMemo(() => {
    const set = new Set<string>(view.hooks);
    for (const h of api.SCRIPT_HOOKS_FALLBACK) set.add(h);
    return [...set];
  }, [view.hooks]);

  const allPermissions = useMemo(() => {
    const set = new Set<string>(view.permissions);
    for (const p of api.SCRIPT_PERMISSIONS_FALLBACK) set.add(p);
    return [...set];
  }, [view.permissions]);

  if (status === "loading") {
    return <LoadingState label={t("panel.plugins.loading")} testId="plugins-scripts-loading" />;
  }
  if (status === "error") {
    return (
      <ErrorState
        title={t("panel.plugins.loadFailed")}
        message={loadError}
        testId="plugins-scripts-error"
        actions={
          <Button variant="outline" size="sm" onClick={refetch} data-testid="plugins-scripts-retry">
            {t("panel.plugins.retry")}
          </Button>
        }
      />
    );
  }

  return (
    <div className={css.tabBody} data-testid="plugins-scripts">
      <p className={css.hint}>{t("panel.plugins.scripts.hint")}</p>
      <div className={css.toolbar}>
        <span className={css.sectionTitle}>{t("panel.plugins.scripts.templates")}</span>
        {templates.map((tpl) => (
          <Button
            key={tpl.id}
            variant="outline"
            size="sm"
            disabled={busy}
            title={tpl.description}
            onClick={() => openFromTemplate(tpl)}
            data-testid={`plugins-scripts-template-${tpl.id}`}
          >
            {tpl.name}
          </Button>
        ))}
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={refetch}
          data-testid="plugins-scripts-refresh"
        >
          {t("panel.plugins.refresh")}
        </Button>
      </div>

      {notice !== null && (
        <div
          className={css.notice}
          data-kind={notice.kind}
          role="status"
          data-testid="plugins-scripts-notice"
        >
          <span>{notice.text}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            {t("panel.plugins.close")}
          </Button>
        </div>
      )}

      {editor !== null && (
        <section className={css.editor} data-testid="plugins-scripts-editor">
          <div className={css.rowTitle}>
            <h3 className={css.sectionTitle}>
              {editor.mode === "new"
                ? t("panel.plugins.scripts.newTitle")
                : t("panel.plugins.scripts.editorTitle")}
            </h3>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setEditor(null)}
              data-testid="plugins-scripts-editor-close"
            >
              {t("panel.plugins.scripts.closeEditor")}
            </Button>
          </div>
          <div className={css.formGrid}>
            <label className={css.field}>
              <span>{t("panel.plugins.scripts.id")}</span>
              <Input
                value={editor.id}
                disabled={editor.mode === "edit"}
                onChange={(ev) => setEditor({ ...editor, id: ev.target.value })}
                data-testid="plugins-scripts-field-id"
              />
            </label>
            <label className={css.field}>
              <span>{t("panel.plugins.scripts.name")}</span>
              <Input
                value={editor.name}
                onChange={(ev) => setEditor({ ...editor, name: ev.target.value })}
                data-testid="plugins-scripts-field-name"
              />
            </label>
            <label className={css.field}>
              <span>{t("panel.plugins.scripts.version")}</span>
              <Input
                value={editor.version}
                onChange={(ev) => setEditor({ ...editor, version: ev.target.value })}
                data-testid="plugins-scripts-field-version"
              />
            </label>
            <label className={css.field}>
              <span>{t("panel.plugins.scripts.timeout")}</span>
              <Input
                value={editor.timeoutMs}
                inputMode="numeric"
                onChange={(ev) => setEditor({ ...editor, timeoutMs: ev.target.value })}
                data-testid="plugins-scripts-field-timeout"
              />
            </label>
            <label className={css.field}>
              <span>{t("panel.plugins.scripts.command")}</span>
              <Input
                value={editor.command}
                onChange={(ev) => setEditor({ ...editor, command: ev.target.value })}
                data-testid="plugins-scripts-field-command"
              />
            </label>
            <label className={css.field}>
              <span>{t("panel.plugins.scripts.description")}</span>
              <Input
                value={editor.description}
                onChange={(ev) => setEditor({ ...editor, description: ev.target.value })}
                data-testid="plugins-scripts-field-description"
              />
            </label>
          </div>
          <div className={css.chipRow}>
            <span className={css.muted}>{t("panel.plugins.scripts.hooksLabel")}</span>
            {allHooks.map((hook) => (
              <label key={hook} className={css.chip}>
                <input
                  type="checkbox"
                  checked={editor.hooks.includes(hook)}
                  onChange={(ev) => toggleInEditor("hooks", hook, ev.target.checked)}
                  data-testid={`plugins-scripts-hook-${hook}`}
                />
                <code className={css.code}>{hook}</code>
              </label>
            ))}
          </div>
          <div className={css.chipRow}>
            <span className={css.muted}>{t("panel.plugins.scripts.permissionsLabel")}</span>
            {allPermissions.map((perm) => (
              <label key={perm} className={css.chip}>
                <input
                  type="checkbox"
                  checked={editor.permissions.includes(perm)}
                  onChange={(ev) => toggleInEditor("permissions", perm, ev.target.checked)}
                  data-testid={`plugins-scripts-perm-${perm}`}
                />
                <code className={css.code}>{perm}</code>
              </label>
            ))}
          </div>
          <label className={css.field}>
            <span>{t("panel.plugins.scripts.source")}</span>
            <textarea
              className={css.textarea}
              rows={10}
              value={editor.source}
              spellCheck={false}
              onChange={(ev) => setEditor({ ...editor, source: ev.target.value })}
              data-testid="plugins-scripts-field-source"
            />
          </label>
          {editorError !== "" && (
            <p className={css.errorText} data-testid="plugins-scripts-editor-error">
              {editorError}
            </p>
          )}
          <div className={css.toolbar}>
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={handleSave}
              data-testid="plugins-scripts-save"
            >
              {t("panel.plugins.scripts.saveScript")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setEditor(null)}>
              {t("panel.plugins.cancel")}
            </Button>
          </div>
        </section>
      )}

      {view.scripts.length === 0 ? (
        <EmptyState
          title={t("panel.plugins.scripts.empty")}
          description={t("panel.plugins.scripts.emptyHint")}
          testId="plugins-scripts-empty"
        />
      ) : (
        <ul className={css.list} data-testid="plugins-scripts-list">
          {view.scripts.map((script) => (
            <li
              key={script.id}
              className={css.row}
              data-testid={`plugins-scripts-row-${script.id}`}
            >
              <div className={css.rowMain}>
                <div className={css.rowTitle}>
                  <strong>{script.name}</strong>
                  <code className={css.code}>{script.id}</code>
                  <span className={css.muted}>{script.version}</span>
                  {script.hooks.map((h) => (
                    <Tag key={h} tone="info">
                      {h}
                    </Tag>
                  ))}
                </div>
                <div className={css.permLine}>
                  <span className={css.muted}>{t("panel.plugins.scripts.permissions")}：</span>
                  {script.permissions.length === 0 ? (
                    <span className={css.muted}>—</span>
                  ) : (
                    script.permissions.map((p) => (
                      <code key={p} className={css.code}>
                        {p}
                      </code>
                    ))
                  )}
                </div>
                {script.description !== "" && <p className={css.desc}>{script.description}</p>}
              </div>
              <div className={css.rowActions}>
                <Switch
                  checked={script.enabled}
                  disabled={busy}
                  label={t("panel.plugins.installed.enable")}
                  onChange={(next) => handleToggleScript(script, next)}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => openEdit(script)}
                  data-testid={`plugins-scripts-edit-${script.id}`}
                >
                  {t("panel.plugins.scripts.edit")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setRunScriptId(script.id);
                    setRunHook(script.hooks[0] ?? "");
                    setRunResult(null);
                    setLogsFor(null);
                  }}
                  data-testid={`plugins-scripts-run-select-${script.id}`}
                >
                  {t("panel.plugins.scripts.runTitle")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => handleShowLogs(script.id)}
                  data-testid={`plugins-scripts-logs-${script.id}`}
                >
                  {t("panel.plugins.scripts.loadLogs")}
                </Button>
                {pendingDelete === script.id ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => handleDelete(script)}
                      data-testid={`plugins-scripts-delete-confirm-${script.id}`}
                    >
                      {t("panel.plugins.confirm")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setPendingDelete(null)}>
                      {t("panel.plugins.cancel")}
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => setPendingDelete(script.id)}
                    data-testid={`plugins-scripts-delete-${script.id}`}
                  >
                    {t("panel.plugins.scripts.delete")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {runScriptId !== null && (
        <section className={css.editor} data-testid="plugins-scripts-bench">
          <h3 className={css.sectionTitle}>
            {t("panel.plugins.scripts.runTitle")}：<code className={css.code}>{runScriptId}</code>
          </h3>
          <div className={css.toolbar}>
            <label className={css.fieldInline}>
              <span>{t("panel.plugins.scripts.runHook")}</span>
              <select
                className={css.select}
                value={runHook}
                onChange={(ev) => setRunHook(ev.target.value)}
                data-testid="plugins-scripts-run-hook"
              >
                {(view.scripts.find((s) => s.id === runScriptId)?.hooks ?? allHooks).map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={handleRun}
              data-testid="plugins-scripts-run"
            >
              {busy ? t("panel.plugins.scripts.running") : t("panel.plugins.scripts.run")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRunScriptId(null)}>
              {t("panel.plugins.close")}
            </Button>
          </div>
          <label className={css.field}>
            <span>{t("panel.plugins.scripts.runInput")}</span>
            <textarea
              className={css.textarea}
              rows={3}
              value={runInput}
              spellCheck={false}
              onChange={(ev) => setRunInput(ev.target.value)}
              data-testid="plugins-scripts-run-input"
            />
          </label>
          {runResult !== null && (
            <div
              className={css.resultBox}
              data-testid="plugins-scripts-run-result"
              data-ok={runResult.ok}
            >
              <p className={css.resultOk}>
                {runResult.ok
                  ? t("panel.plugins.scripts.runOk", { ms: runResult.durationMs })
                  : t("panel.plugins.scripts.runFailed", {
                      message:
                        runResult.error !== null
                          ? `${runResult.error.code}: ${runResult.error.message}`
                          : "",
                    })}
              </p>
              {runResult.denied.length > 0 && (
                <p className={css.errorText}>
                  {t("panel.plugins.scripts.denied", { list: runResult.denied.join(", ") })}
                </p>
              )}
              <div className={css.field}>
                <span className={css.muted}>{t("panel.plugins.scripts.output")}</span>
                <pre className={css.pre} data-testid="plugins-scripts-run-output">
                  {runResult.output}
                </pre>
              </div>
            </div>
          )}
        </section>
      )}

      {logsFor !== null && (
        <section className={css.editor} data-testid="plugins-scripts-logs-panel">
          <div className={css.rowTitle}>
            <h3 className={css.sectionTitle}>
              {t("panel.plugins.scripts.logs")}：<code className={css.code}>{logsFor}</code>
            </h3>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleClearLogs(logsFor)}
              data-testid="plugins-scripts-clear-logs"
            >
              {t("panel.plugins.scripts.clearLogs")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setLogsFor(null)}>
              {t("panel.plugins.close")}
            </Button>
          </div>
          {logs.length === 0 ? (
            <p className={css.hint} data-testid="plugins-scripts-logs-empty">
              {t("panel.plugins.scripts.logsEmpty")}
            </p>
          ) : (
            <ul className={css.logList} data-testid="plugins-scripts-logs-list">
              {logs.map((entry) => (
                <li
                  key={`${entry.scriptId}-${entry.seq}`}
                  className={css.logLine}
                  data-level={entry.level}
                >
                  <code className={css.code}>[{entry.level}]</code> <span>{entry.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
