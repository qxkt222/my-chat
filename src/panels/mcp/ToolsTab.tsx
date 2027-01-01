// panels/mcp/ToolsTab.tsx — 「工具与策略」页签：服务器选择 → 探测工具（mcpManager 透传）→
// 工具浏览（mcp__<serverName>__<tool>）+ 策略矩阵（默认/allow/ask/deny，工具级优先于 *）+
// 自定义工具名 + 决策预览（evaluateTool）。
import { useState, type ReactNode } from "react";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { Button, Input, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import { toolDisplayName } from "./logic";
import { ServerPicker } from "./ServerPicker";
import type { McpController } from "./useMcp";
import css from "./mcp.module.css";

type PolicyChoice = "clear" | "allow" | "ask" | "deny";

export function ToolsTab({ c }: { c: McpController }): ReactNode {
  const { t } = c;
  const [customTool, setCustomTool] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);
  const [evalInput, setEvalInput] = useState("");

  const server = c.activeServer;
  if (server === null) {
    return (
      <div className={css.tabBody} data-testid="mcp-tools-tab">
        <EmptyState title={t("panel.mcp.tools.noServers")} testId="mcp-tools-empty" />
      </div>
    );
  }

  const probe = c.probes[server.serverName];
  const probing = probe === undefined || probe.status === "probing";
  const outcome = probe?.outcome ?? null;
  const truncated = outcome !== null && outcome.ok && outcome.truncated;

  const submitCustom = (): void => {
    const raw = customTool.trim();
    if (raw === "") {
      setCustomError(t("panel.mcp.tools.addToolInvalid"));
      return;
    }
    setCustomError(null);
    setCustomTool("");
    c.applyPolicy(server.id, server.serverName, raw, "ask");
  };

  return (
    <div className={css.tabBody} data-testid="mcp-tools-tab">
      <p className={css.hint}>{t("panel.mcp.tools.hint")}</p>
      <div className={css.pickerRow}>
        <span className={css.label}>{t("panel.mcp.tools.server")}</span>
        <ServerPicker c={c} testIdPrefix="mcp-tools-server-pick" />
      </div>

      <div className={css.probeBox} data-testid="mcp-tools-probe-box">
        <div className={css.probeHead}>
          <Button
            variant="outline"
            size="sm"
            icon={<RefreshCw aria-hidden="true" />}
            onClick={() => {
              c.probeServer(server);
            }}
            disabled={probing}
            data-testid="mcp-tools-probe"
          >
            {probing ? t("panel.mcp.tools.probing") : t("panel.mcp.tools.probe")}
          </Button>
          {probe?.status === "ok" && outcome !== null && outcome.ok ? (
            <span className={css.hint} data-testid="mcp-tools-probe-summary">
              {t("panel.mcp.servers.probeUpdated", { n: outcome.toolNames.length })}
              {outcome.serverInfo !== null
                ? ` · ${t("panel.mcp.tools.serverInfo", {
                    name: outcome.serverInfo.name,
                    version: outcome.serverInfo.version,
                  })}`
                : ""}
            </span>
          ) : null}
        </div>
        {probing ? (
          <p className={css.hint} data-testid="mcp-tools-probing">
            {t("panel.mcp.tools.probing")}
          </p>
        ) : probe?.status === "unavailable" ? (
          <p className={css.errorInline} role="alert" data-testid="mcp-tools-probe-error">
            {t("panel.mcp.servers.probeUnavailable")}
          </p>
        ) : probe?.status === "failed" ? (
          <p className={css.errorInline} role="alert" data-testid="mcp-tools-probe-error">
            {t("panel.mcp.tools.probeFailed", { message: probe.error ?? "" })}
          </p>
        ) : probe?.status === "ok" &&
          outcome !== null &&
          outcome.ok &&
          outcome.toolNames.length === 0 ? (
          <p className={css.hint} data-testid="mcp-tools-probe-empty">
            {t("panel.mcp.tools.probeEmpty")}
          </p>
        ) : null}
        {truncated && outcome !== null && outcome.ok ? (
          <p className={css.warnLine} data-testid="mcp-tools-truncated">
            {t("panel.mcp.tools.truncated", { n: outcome.toolNames.length })}
          </p>
        ) : null}
      </div>

      <section className={css.section} data-testid="mcp-policy-matrix">
        <div className={css.matrixHead}>
          <span className={css.label}>{t("panel.mcp.tools.toolColumn")}</span>
          <span className={css.label}>{t("panel.mcp.tools.policyColumn")}</span>
        </div>
        <ul className={css.matrixList}>
          {c.policyRowList.map((row) => {
            const display = row.wildcard
              ? t("panel.mcp.tools.wildcard")
              : toolDisplayName(server.serverName, row.tool);
            const choices: { value: PolicyChoice; label: string }[] = [
              { value: "clear", label: t("panel.mcp.tools.actInherit") },
              { value: "allow", label: t("panel.mcp.tools.actAllow") },
              { value: "ask", label: t("panel.mcp.tools.actAsk") },
              { value: "deny", label: t("panel.mcp.tools.actDeny") },
            ];
            return (
              <li
                key={row.tool}
                className={css.matrixRow}
                data-testid={`mcp-policy-row-${row.tool}`}
                data-action={row.action ?? ""}
              >
                <code className={css.toolName} data-testid={`mcp-tool-name-${row.tool}`}>
                  {display}
                </code>
                <span className={css.policyButtons} role="group" aria-label={display}>
                  {choices.map((choice) => {
                    const active =
                      choice.value === "clear" ? row.action === null : row.action === choice.value;
                    return (
                      <Button
                        key={choice.value}
                        variant={active ? "primary" : "outline"}
                        size="sm"
                        aria-pressed={active}
                        onClick={() => {
                          c.applyPolicy(server.id, server.serverName, row.tool, choice.value);
                        }}
                        disabled={c.busy || c.readOnly}
                        data-testid={`mcp-policy-${row.tool}-${choice.value}`}
                      >
                        {choice.label}
                      </Button>
                    );
                  })}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <div className={css.inlineForm}>
        <label className={css.fieldGrow}>
          <span className={css.label}>{t("panel.mcp.tools.addToolLabel")}</span>
          <Input
            value={customTool}
            onChange={(event) => {
              setCustomTool(event.target.value);
              setCustomError(null);
            }}
            placeholder={t("panel.mcp.tools.addToolPlaceholder")}
            aria-invalid={customError !== null}
            data-testid="mcp-tools-custom-input"
          />
        </label>
        <Button
          variant="outline"
          size="sm"
          onClick={submitCustom}
          disabled={c.busy || c.readOnly}
          data-testid="mcp-tools-custom-add"
        >
          {t("panel.mcp.tools.addTool")}
        </Button>
      </div>
      {customError !== null ? (
        <span className={css.fieldError} role="alert" data-testid="mcp-tools-custom-error">
          {customError}
        </span>
      ) : null}

      <section className={css.section} data-testid="mcp-eval-section">
        <h3 className={css.sectionTitle}>
          <ShieldCheck aria-hidden="true" /> {t("panel.mcp.tools.evalTitle")}
        </h3>
        <div className={css.inlineForm}>
          <label className={css.fieldGrow}>
            <span className={css.label}>{t("panel.mcp.tools.evalPlaceholder")}</span>
            <Input
              value={evalInput}
              onChange={(event) => {
                setEvalInput(event.target.value);
              }}
              placeholder={t("panel.mcp.tools.evalPlaceholder")}
              data-testid="mcp-eval-input"
            />
          </label>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              c.runEvaluate(evalInput);
            }}
            disabled={c.evalState.status === "busy"}
            data-testid="mcp-eval-run"
          >
            {t("panel.mcp.tools.evalButton")}
          </Button>
        </div>
        {c.evalState.status !== "idle" ? (
          <p
            className={c.evalState.status === "error" ? css.errorInline : css.evalResult}
            role={c.evalState.status === "error" ? "alert" : "status"}
            data-testid="mcp-eval-result"
            data-status={c.evalState.status}
          >
            {c.evalState.status === "busy" ? t("panel.mcp.tools.evalBusy") : c.evalState.text}
          </p>
        ) : null}
        {c.evalState.status === "done" && c.evalState.result !== null ? (
          <div className={css.evalMeta}>
            <Tag
              tone={
                c.evalState.result.decision === "allow"
                  ? "success"
                  : c.evalState.result.decision === "deny"
                    ? "danger"
                    : "warning"
              }
            >
              {c.evalState.result.decision}
            </Tag>
            {c.evalState.result.serverName !== null ? (
              <code className={css.code}>{c.evalState.result.serverName}</code>
            ) : null}
            {c.evalState.result.tool !== null ? (
              <code className={css.code}>{c.evalState.result.tool}</code>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
