// panels/mcp/ServersTab.tsx — 「服务器」页签：服务器列表（配置摘要 / env 引用与掩码 / mcpManager 运行状态 /
// 探测结果 / 启用停用 / 重连 / 探测 / 编辑 / 两步删除）+ 新建/编辑表单（stdio 配置 + env 模板占位）。
import type { ReactNode } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import type { McpServerRecord } from "./types";
import {
  describeEnvValue,
  describeManagerStatus,
  draftErrorText,
  envDisplayRows,
  findManagerServer,
} from "./logic";
import type { McpController } from "./useMcp";
import css from "./mcp.module.css";

function EnvRefView({ stored, emptyText }: { stored: string; emptyText: string }): ReactNode {
  const entry = describeEnvValue(stored);
  if (entry.kind === "empty") return <span className={css.envEmpty}>{emptyText}</span>;
  if (entry.kind === "hidden") return <span className={css.masked}>••••••</span>;
  return (
    <span className={css.envRefLine}>
      <code className={css.code}>{`\${credential:${entry.ref ?? ""}}`}</code>
      <span className={css.masked} aria-hidden="true">
        ••••••
      </span>
    </span>
  );
}

function ServerEditor({ c }: { c: McpController }): ReactNode {
  const { t } = c;
  const draft = c.editor;
  if (draft === null) return null;
  const editing = draft.id !== null;
  return (
    <form
      className={css.editor}
      data-testid="mcp-server-editor"
      onSubmit={(event) => {
        event.preventDefault();
        c.saveServer();
      }}
    >
      <div className={css.editorHead}>
        <h2 className={css.sectionTitle} data-testid="mcp-editor-title">
          {editing
            ? t("panel.mcp.servers.form.editTitle", { name: draft.name })
            : t("panel.mcp.servers.form.newTitle")}
        </h2>
      </div>

      <div className={css.formGrid}>
        <label className={css.field}>
          <span className={css.label}>{t("panel.mcp.servers.form.name")}</span>
          <Input
            value={draft.name}
            onChange={(event) => {
              c.patchServerDraft({ name: event.target.value });
            }}
            placeholder={t("panel.mcp.servers.form.namePlaceholder")}
            aria-invalid={c.editorErrors.name !== undefined}
            data-testid="mcp-field-name"
          />
          {c.editorErrors.name !== undefined ? (
            <span className={css.fieldError} role="alert" data-testid="mcp-field-error-name">
              {t(c.editorErrors.name)}
            </span>
          ) : null}
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panel.mcp.servers.form.serverName")}</span>
          <Input
            value={draft.serverName}
            onChange={(event) => {
              c.patchServerDraft({ serverName: event.target.value });
            }}
            placeholder={t("panel.mcp.servers.form.serverNamePlaceholder")}
            aria-invalid={c.editorErrors.serverName !== undefined}
            data-testid="mcp-field-server-name"
          />
          {c.editorErrors.serverName !== undefined ? (
            <span className={css.fieldError} role="alert" data-testid="mcp-field-error-server-name">
              {t(c.editorErrors.serverName)}
            </span>
          ) : (
            <span className={css.hint}>{t("panel.mcp.servers.form.serverNameHint")}</span>
          )}
        </label>

        <label className={css.field}>
          <span className={css.label}>{t("panel.mcp.servers.form.command")}</span>
          <Input
            value={draft.command}
            onChange={(event) => {
              c.patchServerDraft({ command: event.target.value });
            }}
            placeholder={t("panel.mcp.servers.form.commandPlaceholder")}
            aria-invalid={c.editorErrors.command !== undefined}
            data-testid="mcp-field-command"
          />
          {c.editorErrors.command !== undefined ? (
            <span className={css.fieldError} role="alert" data-testid="mcp-field-error-command">
              {t(c.editorErrors.command)}
            </span>
          ) : null}
        </label>

        <div className={css.field}>
          <span className={css.label}>{t("panel.mcp.servers.transport")}</span>
          <span className={css.transportLine}>
            <Tag tone="outline">stdio</Tag>
            <span className={css.hint} data-testid="mcp-transport-note">
              {t("panel.mcp.servers.transportStdioOnly")}
            </span>
          </span>
        </div>

        <label className={`${css.field} ${css.fieldWide}`}>
          <span className={css.label}>{t("panel.mcp.servers.form.args")}</span>
          <textarea
            className={css.textarea}
            rows={3}
            value={draft.argsText}
            onChange={(event) => {
              c.patchServerDraft({ argsText: event.target.value });
            }}
            placeholder={t("panel.mcp.servers.form.argsPlaceholder")}
            data-testid="mcp-field-args"
          />
        </label>
      </div>

      <div className={css.envSection}>
        <div className={css.envHead}>
          <span className={css.label}>{t("panel.mcp.servers.form.env")}</span>
          <Button
            variant="outline"
            size="sm"
            icon={<Plus aria-hidden="true" />}
            onClick={c.addEnvRow}
            disabled={c.readOnly || c.busy}
            data-testid="mcp-env-add"
          >
            {t("panel.mcp.servers.envAdd")}
          </Button>
        </div>
        <p className={css.hint}>{t("panel.mcp.servers.envHint")}</p>
        <p className={css.hint}>{t("panel.mcp.servers.envKeepHint")}</p>
        {draft.envRows.length > 0 ? (
          <ul className={css.envList}>
            {draft.envRows.map((row) => (
              <li key={row.uid} className={css.envRow} data-testid={`mcp-env-row-${row.uid}`}>
                {row.stored !== null ? (
                  <>
                    <code className={css.envKey} data-testid={`mcp-env-key-${row.uid}`}>
                      {row.key}
                    </code>
                    <span className={css.envStored} data-testid={`mcp-env-ref-${row.uid}`}>
                      <EnvRefView stored={row.stored} emptyText={t("panel.mcp.servers.envEmpty")} />
                    </span>
                  </>
                ) : (
                  <Input
                    className={css.envKeyInput ?? ""}
                    value={row.key}
                    onChange={(event) => {
                      c.patchEnvRow(row.uid, { key: event.target.value });
                    }}
                    placeholder={t("panel.mcp.servers.form.envKeyPlaceholder")}
                    aria-label={t("panel.mcp.servers.envKey")}
                    data-testid={`mcp-env-key-${row.uid}`}
                  />
                )}
                <Input
                  className={css.envValueInput ?? ""}
                  type="password"
                  autoComplete="off"
                  value={row.value}
                  onChange={(event) => {
                    c.patchEnvRow(row.uid, { value: event.target.value });
                  }}
                  placeholder={t("panel.mcp.servers.envValuePlaceholder")}
                  aria-label={t("panel.mcp.servers.envValue")}
                  data-testid={`mcp-env-value-${row.uid}`}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 aria-hidden="true" />}
                  aria-label={t("panel.mcp.servers.envRemove")}
                  title={t("panel.mcp.servers.envRemove")}
                  onClick={() => {
                    c.removeEnvRow(row.uid);
                  }}
                  disabled={c.readOnly || c.busy}
                  data-testid={`mcp-env-remove-${row.uid}`}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {c.editorErrors.env !== undefined ? (
          <span className={css.fieldError} role="alert" data-testid="mcp-field-error-env">
            {draftErrorText(t, c.editorErrors.env)}
          </span>
        ) : null}
        <p className={css.hint}>{t("panel.mcp.servers.form.secretNote")}</p>
      </div>

      <div className={css.checkRow}>
        <Checkbox
          checked={draft.enabled}
          onChange={(next) => {
            c.patchServerDraft({ enabled: next });
          }}
          disabled={c.readOnly || c.busy}
          label={t("panel.mcp.servers.enable")}
        />
      </div>

      <div className={css.formActions}>
        <Button
          variant="primary"
          size="sm"
          type="submit"
          disabled={c.busy || c.readOnly}
          data-testid="mcp-editor-save"
        >
          {c.busy ? t("panel.mcp.saveBusy") : t("panel.mcp.save")}
        </Button>
        <Button variant="ghost" size="sm" onClick={c.closeEditor} data-testid="mcp-editor-cancel">
          {t("panel.mcp.cancel")}
        </Button>
      </div>
    </form>
  );
}

function ServerCard({ c, server }: { c: McpController; server: McpServerRecord }): ReactNode {
  const { t } = c;
  const envRows = envDisplayRows(server);
  const deleting = c.pendingDelete === server.id;
  const mgr = findManagerServer(c.manager, server.serverName);
  const managerUnavailable = c.manager !== null && !c.manager.available;
  const statusView = mgr !== null ? describeManagerStatus(mgr.status, t) : null;
  const lastError =
    statusView !== null && statusView.lastError !== null
      ? statusView.lastError
      : mgr !== null && mgr.authError !== null && mgr.authError !== ""
        ? mgr.authError
        : null;
  const probe = c.probes[server.serverName];
  const isReconnecting = c.reconnecting === server.serverName;

  return (
    <li
      className={css.card}
      data-testid={`mcp-server-${server.id}`}
      data-enabled={server.enabled ? "true" : "false"}
    >
      <div className={css.cardHead}>
        <div className={css.cardTitleLine}>
          <span className={css.cardTitle} data-testid={`mcp-server-name-${server.id}`}>
            {server.name}
          </span>
          <Tag tone={server.enabled ? "success" : "neutral"}>
            {server.enabled ? t("panel.mcp.servers.enabled") : t("panel.mcp.servers.disabled")}
          </Tag>
          <code className={css.code} data-testid={`mcp-server-name-code-${server.id}`}>
            {server.serverName}
          </code>
          <Tag tone="outline">{server.transport}</Tag>
        </div>
        <div className={css.cardActions}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              c.toggleServerEnabled(server);
            }}
            disabled={c.busy || c.readOnly}
            data-testid={`mcp-toggle-${server.id}`}
          >
            {server.enabled ? t("panel.mcp.servers.disable") : t("panel.mcp.servers.enable")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            icon={<RefreshCw aria-hidden="true" />}
            onClick={() => {
              c.reconnectServer(server);
            }}
            disabled={c.busy || c.readOnly || isReconnecting || managerUnavailable}
            data-testid={`mcp-reconnect-${server.id}`}
          >
            {isReconnecting
              ? t("panel.mcp.servers.reconnecting")
              : t("panel.mcp.servers.reconnect")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              c.probeServer(server);
            }}
            disabled={probe?.status === "probing" || managerUnavailable}
            data-testid={`mcp-probe-${server.id}`}
          >
            {probe?.status === "probing"
              ? t("panel.mcp.servers.probing")
              : t("panel.mcp.servers.probe")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={<Pencil aria-hidden="true" />}
            aria-label={t("panel.mcp.servers.edit")}
            title={t("panel.mcp.servers.edit")}
            onClick={() => {
              c.openEditServer(server);
            }}
            disabled={c.readOnly || c.busy}
            data-testid={`mcp-edit-${server.id}`}
          />
          <Button
            variant="ghost"
            size="sm"
            icon={<Trash2 aria-hidden="true" />}
            aria-label={t("panel.mcp.servers.delete")}
            title={t("panel.mcp.servers.delete")}
            onClick={() => {
              c.askDeleteServer(server.id);
            }}
            disabled={c.readOnly || c.busy}
            data-testid={`mcp-delete-${server.id}`}
          />
        </div>
      </div>

      <p className={css.cmdLine} data-testid={`mcp-server-cmd-${server.id}`}>
        <code className={css.code}>{server.command}</code>
        {server.args.length > 0 ? (
          <span className={css.argsText}>{server.args.join(" ")}</span>
        ) : null}
      </p>

      {envRows.length > 0 ? (
        <ul className={css.envView} aria-label={t("panel.mcp.servers.env")}>
          {envRows.map((row) => (
            <li
              key={row.key}
              className={css.envViewRow}
              data-testid={`mcp-env-${server.id}-${row.key}`}
            >
              <code className={css.envKey}>{row.key}</code>
              <span className={css.envStored}>
                {row.display.kind === "ref" ? (
                  <code className={css.code}>{`\${credential:${row.display.ref ?? ""}}`}</code>
                ) : row.display.kind === "empty" ? (
                  <span className={css.envEmpty}>{t("panel.mcp.servers.envEmpty")}</span>
                ) : (
                  <span className={css.envEmpty}>{t("panel.mcp.servers.envHidden")}</span>
                )}
              </span>
              {row.display.kind === "ref" ? (
                <>
                  <span className={css.masked} aria-hidden="true">
                    ••••••
                  </span>
                  <span className={css.hint}>{t("panel.mcp.servers.envMasked")}</span>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <div className={css.runtime} data-testid={`mcp-runtime-${server.id}`}>
        <span className={css.runtimeLabel}>{t("panel.mcp.status.label")}</span>
        {managerUnavailable ? (
          <span className={css.hint} data-testid={`mcp-status-unavailable-${server.id}`}>
            {t("panel.mcp.status.managerUnavailable")}
          </span>
        ) : mgr === null ? (
          <span className={css.hint} data-testid={`mcp-status-stale-${server.id}`}>
            {t("panel.mcp.status.stale")}
          </span>
        ) : statusView !== null ? (
          <>
            <Tag tone={statusView.tone} className={css.statusTag}>
              <span data-testid={`mcp-status-${server.id}`}>{statusView.label}</span>
            </Tag>
            {lastError !== null ? (
              <span className={css.errorInline} data-testid={`mcp-status-error-${server.id}`}>
                {t("panel.mcp.status.lastError", { message: lastError })}
              </span>
            ) : null}
          </>
        ) : null}
      </div>

      {probe !== undefined ? (
        <div className={css.probeLine} data-testid={`mcp-probe-state-${server.id}`}>
          {probe.status === "probing" ? (
            <span className={css.hint}>{t("panel.mcp.servers.probing")}</span>
          ) : probe.status === "ok" && probe.outcome !== null && probe.outcome.ok ? (
            <span className={css.hint}>
              {t("panel.mcp.servers.probeUpdated", { n: probe.outcome.toolNames.length })}
            </span>
          ) : probe.status === "unavailable" ? (
            <span className={css.errorInline}>{t("panel.mcp.servers.probeUnavailable")}</span>
          ) : (
            <span className={css.errorInline}>
              {t("panel.mcp.servers.probeFailed", { message: probe.error ?? "" })}
            </span>
          )}
        </div>
      ) : null}

      {deleting ? (
        <div className={css.confirmBox} role="alert">
          <span className={css.dangerLine} data-testid={`mcp-delete-confirm-${server.id}`}>
            {t("panel.mcp.servers.deleteConfirm", { name: server.name })}
          </span>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              c.confirmDeleteServer(server);
            }}
            disabled={c.busy || c.readOnly}
            data-testid={`mcp-confirm-delete-${server.id}`}
          >
            {t("panel.mcp.servers.confirmDelete")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={c.cancelDeleteServer}
            data-testid={`mcp-cancel-delete-${server.id}`}
          >
            {t("panel.mcp.cancel")}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export function ServersTab({ c }: { c: McpController }): ReactNode {
  const { t } = c;
  return (
    <div className={css.tabBody} data-testid="mcp-servers-tab">
      {c.editor !== null ? (
        <ServerEditor c={c} />
      ) : (
        <>
          <div className={css.toolbar}>
            <span className={css.count} data-testid="mcp-servers-count">
              {t("panel.mcp.servers.count", { n: c.servers.length })}
            </span>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus aria-hidden="true" />}
              onClick={c.openNewServer}
              disabled={c.readOnly || c.busy}
              data-testid="mcp-new-server"
            >
              {t("panel.mcp.servers.new")}
            </Button>
          </div>

          {c.manager !== null && !c.manager.available ? (
            <p className={css.noticeInline} role="status" data-testid="mcp-manager-unavailable">
              {t("panel.mcp.status.managerUnavailable")}
            </p>
          ) : null}

          {c.servers.length === 0 ? (
            <EmptyState
              title={t("panel.mcp.servers.empty")}
              description={t("panel.mcp.servers.emptyHint")}
              testId="mcp-servers-empty"
            />
          ) : (
            <ul className={css.list}>
              {c.servers.map((server) => (
                <ServerCard key={server.id} c={c} server={server} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
