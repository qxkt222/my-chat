// panels/mcp/GrantsTab.tsx — 「授权」页签：有效 grants 列表（永久 / 一次性 / 临时含过期时间与剩余分钟 / 已过期）+
// 撤销 + 添加授权（临时/永久一起用 grantMinutes；一次性 grantOnce）。
import { useMemo, useState, type ReactNode } from "react";
import { KeyRound } from "lucide-react";
import { Button, Input, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import { formatDateTime, grantState, isValidGrantMinutes, probeToolNames } from "./logic";
import type { GrantRecord } from "./types";
import type { McpController } from "./useMcp";
import css from "./mcp.module.css";

function uniqueStrings(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function GrantsTab({ c }: { c: McpController }): ReactNode {
  const { t } = c;
  const [serverId, setServerId] = useState("");
  const [tool, setTool] = useState("*");
  const [minutesText, setMinutesText] = useState("30");

  const activeId =
    serverId !== "" && c.servers.some((s) => s.id === serverId)
      ? serverId
      : (c.activeServerId ?? "");
  const server = c.servers.find((s) => s.id === activeId) ?? null;

  const toolOptions = useMemo(() => {
    const probed =
      server === null ? [] : probeToolNames(c.probes[server.serverName]?.outcome ?? null);
    const fromPolicies = c.policies
      .filter((p) => p.serverId === activeId && p.tool !== "*")
      .map((p) => p.tool);
    const fromGrants = c.grants
      .filter((g) => g.serverId === activeId && g.tool !== "*")
      .map((g) => g.tool);
    return uniqueStrings(["*", ...probed, ...fromPolicies, ...fromGrants]);
  }, [server, c.probes, c.policies, c.grants, activeId]);

  const effectiveTool = toolOptions.includes(tool) ? tool : "*";
  const nowSecs = Math.floor(new Date().getTime() / 1000);

  const serverLabel = (id: string): string => {
    const hit = c.servers.find((s) => s.id === id);
    return hit === undefined ? id : `${hit.name} (${hit.serverName})`;
  };

  const serverNameOf = (id: string): string => {
    const hit = c.servers.find((s) => s.id === id);
    return hit === undefined ? id : hit.serverName;
  };

  const minutesValid = isValidGrantMinutes(
    minutesText.trim() === "" ? Number.NaN : Number(minutesText.trim())
  );

  const renderExpiry = (grant: GrantRecord): ReactNode => {
    const state = grantState(grant, nowSecs);
    if (state.kind === "oneTime") {
      return <Tag tone="info">{t("panel.mcp.grants.oneTime")}</Tag>;
    }
    if (state.kind === "permanent") {
      return <Tag tone="success">{t("panel.mcp.grants.permanent")}</Tag>;
    }
    if (state.kind === "expired" || state.expiresAtMs === null) {
      return <Tag tone="danger">{t("panel.mcp.grants.expired")}</Tag>;
    }
    return (
      <span className={css.expiryLine}>
        <Tag tone="warning">
          {t("panel.mcp.grants.form.durationMinutes", { minutes: state.remainingMinutes ?? 0 })}
        </Tag>
        <span className={css.hint}>
          {t("panel.mcp.grants.expiresAt", {
            time: formatDateTime(state.expiresAtMs),
            minutes: state.remainingMinutes ?? 0,
          })}
        </span>
      </span>
    );
  };

  return (
    <div className={css.tabBody} data-testid="mcp-grants-tab">
      <p className={css.hint}>{t("panel.mcp.grants.hint")}</p>

      <section className={css.section} data-testid="mcp-grants-form">
        <h3 className={css.sectionTitle}>
          <KeyRound aria-hidden="true" /> {t("panel.mcp.grants.form.title")}
        </h3>
        <div className={css.grantForm}>
          <label className={css.fieldGrow}>
            <span className={css.label}>{t("panel.mcp.grants.form.server")}</span>
            <select
              className={css.select}
              value={activeId}
              onChange={(event) => {
                setServerId(event.target.value);
                setTool("*");
              }}
              data-testid="mcp-grant-server"
            >
              {c.servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.serverName})
                </option>
              ))}
            </select>
          </label>
          <label className={css.fieldGrow}>
            <span className={css.label}>{t("panel.mcp.grants.form.tool")}</span>
            <select
              className={css.select}
              value={effectiveTool}
              onChange={(event) => {
                setTool(event.target.value);
              }}
              data-testid="mcp-grant-tool"
            >
              {toolOptions.map((name) => (
                <option key={name} value={name}>
                  {name === "*" ? t("panel.mcp.grants.allTools") : name}
                </option>
              ))}
            </select>
          </label>
          <label className={css.fieldGrow}>
            <span className={css.label}>{t("panel.mcp.grants.form.minutes")}</span>
            <Input
              value={minutesText}
              onChange={(event) => {
                setMinutesText(event.target.value);
              }}
              inputMode="numeric"
              aria-invalid={!minutesValid}
              data-testid="mcp-grant-minutes"
            />
          </label>
          <div className={css.formActions}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                c.addGrant(activeId, server?.serverName ?? "", effectiveTool, minutesText, "grant");
              }}
              disabled={c.busy || c.readOnly || server === null}
              data-testid="mcp-grant-add"
            >
              {t("panel.mcp.grants.form.grant")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                c.addGrant(activeId, server?.serverName ?? "", effectiveTool, minutesText, "once");
              }}
              disabled={c.busy || c.readOnly || server === null}
              data-testid="mcp-grant-once"
            >
              {t("panel.mcp.grants.form.grantOnce")}
            </Button>
          </div>
        </div>
      </section>

      {c.grants.length === 0 ? (
        <EmptyState title={t("panel.mcp.grants.empty")} testId="mcp-grants-empty" />
      ) : (
        <section className={css.section}>
          <h3 className={css.sectionTitle}>{t("panel.mcp.grants.title")}</h3>
          <div className={css.grantHead}>
            <span className={css.label}>{t("panel.mcp.grants.serverColumn")}</span>
            <span className={css.label}>{t("panel.mcp.grants.toolColumn")}</span>
            <span className={css.label}>{t("panel.mcp.grants.expiryColumn")}</span>
            <span className={css.label}>{t("panel.mcp.grants.actionsColumn")}</span>
          </div>
          <ul className={css.list}>
            {c.grants.map((grant) => (
              <li
                key={`${grant.serverId}__${grant.tool}`}
                className={css.grantRow}
                data-testid={`mcp-grant-row-${grant.serverId}-${grant.tool}`}
              >
                <span className={css.grantCell} data-testid="mcp-grant-server-label">
                  {serverLabel(grant.serverId)}
                </span>
                <code className={css.toolName}>
                  {grant.tool === "*" ? t("panel.mcp.grants.allTools") : grant.tool}
                </code>
                <span className={css.grantCell} data-testid="mcp-grant-expiry">
                  {renderExpiry(grant)}
                </span>
                <span className={css.grantActions}>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      c.revokeGrant(grant.serverId, serverNameOf(grant.serverId), grant.tool);
                    }}
                    disabled={c.busy || c.readOnly}
                    data-testid={`mcp-grant-revoke-${grant.serverId}-${grant.tool}`}
                  >
                    {t("panel.mcp.grants.revoke")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
