// panels/mcp/LiteTab.tsx — 「对话白名单」页签：会话级 lite 白名单编辑（允许 / 禁用 / 未设置 / 排除墓碑），
// 镜像内核 isLiteAllowed 的生效判定；支持添加自定义工具名（加入允许）。
import { useState, type ReactNode } from "react";
import { Button, Input, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import { toolDisplayName } from "./logic";
import { ServerPicker } from "./ServerPicker";
import type { McpController } from "./useMcp";
import css from "./mcp.module.css";

export function LiteTab({ c }: { c: McpController }): ReactNode {
  const { t } = c;
  const [customTool, setCustomTool] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);

  const server = c.activeServer;
  if (server === null) {
    return (
      <div className={css.tabBody} data-testid="mcp-lite-tab">
        <EmptyState title={t("panel.mcp.lite.noServers")} testId="mcp-lite-empty" />
      </div>
    );
  }

  const submitCustom = (): void => {
    const raw = customTool.trim();
    if (raw === "") {
      setCustomError(t("panel.mcp.lite.addToolInvalid"));
      return;
    }
    setCustomError(null);
    setCustomTool("");
    c.setLite(server.id, raw, true);
  };

  const stateLabel = (state: "allow" | "exclude" | "unset"): string => {
    if (state === "allow") return t("panel.mcp.lite.allowed");
    if (state === "exclude") return t("panel.mcp.lite.excluded");
    return t("panel.mcp.lite.unset");
  };

  const stateTone = (state: "allow" | "exclude" | "unset"): "success" | "warning" | "quiet" => {
    if (state === "allow") return "success";
    if (state === "exclude") return "warning";
    return "quiet";
  };

  return (
    <div className={css.tabBody} data-testid="mcp-lite-tab">
      <p className={css.hint}>{t("panel.mcp.lite.hint")}</p>
      <p className={css.hint}>{t("panel.mcp.lite.tombstoneNote")}</p>
      <div className={css.pickerRow}>
        <span className={css.label}>{t("panel.mcp.lite.server")}</span>
        <ServerPicker c={c} testIdPrefix="mcp-lite-server-pick" />
      </div>

      <ul className={css.matrixList} data-testid="mcp-lite-rows">
        {c.liteRowList.map((row) => {
          const display = row.wildcard
            ? t("panel.mcp.lite.wildcard")
            : toolDisplayName(server.serverName, row.tool);
          return (
            <li
              key={row.tool}
              className={css.matrixRow}
              data-testid={`mcp-lite-row-${row.tool}`}
              data-state={row.state}
              data-effective={row.effective ? "true" : "false"}
            >
              <code className={css.toolName} data-testid={`mcp-lite-name-${row.tool}`}>
                {display}
              </code>
              <span className={css.liteBadges}>
                <Tag tone={stateTone(row.state)} className={css.statusTag}>
                  <span data-testid={`mcp-lite-state-${row.tool}`}>{stateLabel(row.state)}</span>
                </Tag>
                <span className={css.hint} data-testid={`mcp-lite-effective-${row.tool}`}>
                  {row.effective
                    ? t("panel.mcp.lite.effectiveOn")
                    : t("panel.mcp.lite.effectiveOff")}
                </span>
              </span>
              <span className={css.policyButtons} role="group" aria-label={display}>
                <Button
                  variant={row.state === "allow" ? "primary" : "outline"}
                  size="sm"
                  onClick={() => {
                    c.setLite(server.id, row.tool, true);
                  }}
                  disabled={c.busy || c.readOnly}
                  data-testid={`mcp-lite-allow-${row.tool}`}
                >
                  {t("panel.mcp.lite.allow")}
                </Button>
                <Button
                  variant={row.state === "exclude" ? "primary" : "outline"}
                  size="sm"
                  onClick={() => {
                    c.setLite(server.id, row.tool, false);
                  }}
                  disabled={c.busy || c.readOnly}
                  data-testid={`mcp-lite-deny-${row.tool}`}
                >
                  {t("panel.mcp.lite.disallow")}
                </Button>
              </span>
            </li>
          );
        })}
      </ul>

      <div className={css.inlineForm}>
        <label className={css.fieldGrow}>
          <span className={css.label}>{t("panel.mcp.lite.addToolLabel")}</span>
          <Input
            value={customTool}
            onChange={(event) => {
              setCustomTool(event.target.value);
              setCustomError(null);
            }}
            placeholder={t("panel.mcp.lite.addToolPlaceholder")}
            aria-invalid={customError !== null}
            data-testid="mcp-lite-custom-input"
          />
        </label>
        <Button
          variant="outline"
          size="sm"
          onClick={submitCustom}
          disabled={c.busy || c.readOnly}
          data-testid="mcp-lite-custom-add"
        >
          {t("panel.mcp.lite.addTool")}
        </Button>
      </div>
      {customError !== null ? (
        <span className={css.fieldError} role="alert" data-testid="mcp-lite-custom-error">
          {customError}
        </span>
      ) : null}
    </div>
  );
}
