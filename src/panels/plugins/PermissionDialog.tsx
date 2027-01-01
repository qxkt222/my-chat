// panels/plugins/PermissionDialog.tsx — 安装/更新权限确认（三级：低 / 中 / 高；含 Host 半必须显式勾选）。
// 规则照 03 §5.7：显示名称/版本/作者/来源/sha256 前 16 位/引擎兼容结论；权限按风险分组；
// 含 Host 半（host.bundle）时「确认」按钮在勾选确认前保持禁用，并传 confirmHost=true 给内核。

import { useState, type ReactNode } from "react";
import { Button, Checkbox, Modal, Tag } from "@/ui/primitives";
import type { InspectResult } from "./api";
import type { PluginsT } from "./i18n";
import css from "./plugins.module.css";

export function permissionRiskLabel(t: PluginsT, token: string): string {
  switch (token) {
    case "ui:notify":
      return t("panel.plugins.perm.desc.ui:notify");
    case "ui:navigate":
      return t("panel.plugins.perm.desc.ui:navigate");
    case "ui:palette":
      return t("panel.plugins.perm.desc.ui:palette");
    case "ui:command":
      return t("panel.plugins.perm.desc.ui:command");
    case "ui:inspector":
      return t("panel.plugins.perm.desc.ui:inspector");
    case "ui:statusbar":
      return t("panel.plugins.perm.desc.ui:statusbar");
    case "storage:kv":
      return t("panel.plugins.perm.desc.storage:kv");
    case "settings:kv":
      return t("panel.plugins.perm.desc.settings:kv");
    case "host:dialog":
      return t("panel.plugins.perm.desc.host:dialog");
    case "host:window":
      return t("panel.plugins.perm.desc.host:window");
    case "host:clipboard":
      return t("panel.plugins.perm.desc.host:clipboard");
    case "host:opener":
      return t("panel.plugins.perm.desc.host:opener");
    case "host:notify":
      return t("panel.plugins.perm.desc.host:notify");
    case "host.bundle":
      return t("panel.plugins.perm.desc.host.bundle");
    default:
      break;
  }
  if (token.startsWith("net:fetch:")) {
    return t("panel.plugins.perm.desc.net:fetch", { origin: token.slice("net:fetch:".length) });
  }
  if (token.startsWith("kernel:")) {
    const rest = token.slice("kernel:".length);
    if (rest.endsWith(".read")) {
      return t("panel.plugins.perm.desc.kernelRead", { ns: rest.slice(0, -".read".length) });
    }
    return t("panel.plugins.perm.desc.kernel", { ns: rest });
  }
  if (token.startsWith("host:")) {
    return t("panel.plugins.perm.desc.host", { perm: token.slice("host:".length) });
  }
  return token;
}

export interface PermissionDialogProps {
  open: boolean;
  mode: "install" | "update";
  inspect: InspectResult | null;
  sourceLabel: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (opts: { confirmHost: boolean }) => void;
  t: PluginsT;
}

export function PermissionDialog(props: PermissionDialogProps): ReactNode {
  const { open, mode, inspect, sourceLabel, busy, onCancel, onConfirm, t } = props;
  // 勾选与「当前包」绑定：换包（id/version/sha256 变化）或重新打开时自然失效，无需 effect 重置。
  const dialogKey = inspect === null ? "" : `${inspect.id}|${inspect.version}|${inspect.sha256}`;
  const [ackKey, setAckKey] = useState<string | null>(null);
  const ack = dialogKey !== "" && ackKey === dialogKey;

  if (inspect === null) return null;

  const setAck = (next: boolean): void => setAckKey(next ? dialogKey : null);

  const grouped: Record<"low" | "medium" | "high", string[]> = { low: [], medium: [], high: [] };
  for (const risk of inspect.risks) grouped[risk.tier].push(risk.token);
  const hasHost = inspect.host !== null || grouped.high.length > 0;
  const canConfirm = !busy && inspect.engineSatisfied && (!hasHost || ack);
  const tiers: Array<{
    key: "low" | "medium" | "high";
    label: string;
    tone: "neutral" | "warning" | "danger";
  }> = [
    { key: "low", label: t("panel.plugins.perm.tier.low"), tone: "neutral" },
    { key: "medium", label: t("panel.plugins.perm.tier.medium"), tone: "warning" },
    { key: "high", label: t("panel.plugins.perm.tier.high"), tone: "danger" },
  ];

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={
        mode === "install"
          ? t("panel.plugins.perm.title", { name: inspect.name })
          : t("panel.plugins.perm.updateTitle", { name: inspect.name })
      }
      closeLabel={t("panel.plugins.close")}
      contentClassName={css.modalBody ?? ""}
      footer={
        <div className={css.modalActions}>
          <Button variant="outline" size="sm" onClick={onCancel} data-testid="plugins-perm-cancel">
            {t("panel.plugins.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canConfirm}
            onClick={() => onConfirm({ confirmHost: hasHost })}
            data-testid="plugins-perm-confirm"
          >
            {busy
              ? t("panel.plugins.perm.installing")
              : mode === "install"
                ? t("panel.plugins.perm.confirmInstall")
                : t("panel.plugins.perm.confirmUpdate")}
          </Button>
        </div>
      }
    >
      <div className={css.permDialog} data-testid="plugins-perm-dialog">
        <strong data-testid="plugins-perm-name">{inspect.name}</strong>
        <dl className={css.permMeta}>
          <dt>{t("panel.plugins.installed.format.v3")}</dt>
          <dd data-testid="plugins-perm-id">{inspect.id}</dd>
          <dt>{t("panel.plugins.perm.version", { version: inspect.version })}</dt>
          <dd>
            {t("panel.plugins.perm.author", {
              author: inspect.author || t("panel.plugins.unknown"),
            })}
          </dd>
          <dt>{t("panel.plugins.perm.source", { source: sourceLabel })}</dt>
          <dd data-testid="plugins-perm-sha">
            {t("panel.plugins.perm.sha256", { hash: inspect.sha256.slice(0, 16) })}
          </dd>
        </dl>

        <p
          className={inspect.engineSatisfied ? css.hint : css.engineBad}
          data-testid="plugins-perm-engine"
        >
          {inspect.engineSatisfied
            ? t("panel.plugins.perm.engineOk", { range: inspect.engines.mychat })
            : t("panel.plugins.perm.engineBad", { message: inspect.engineMessage ?? "" })}
        </p>

        {inspect.risks.length === 0 ? (
          <p className={css.hint}>{t("panel.plugins.perm.noRisks")}</p>
        ) : (
          <div className={css.riskGroups}>
            {tiers.map((tier) =>
              grouped[tier.key].length === 0 ? null : (
                <section
                  key={tier.key}
                  className={css.riskGroup}
                  data-testid={`plugins-perm-tier-${tier.key}`}
                >
                  <h4 className={css.riskTitle}>
                    <Tag tone={tier.tone}>{tier.label}</Tag>
                  </h4>
                  <ul className={css.riskList}>
                    {grouped[tier.key].map((token) => (
                      <li key={token} className={css.riskItem}>
                        <code className={css.code}>{token}</code>
                        <span>{permissionRiskLabel(t, token)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            )}
          </div>
        )}

        {hasHost && (
          <Checkbox
            className={css.hostAck ?? ""}
            checked={ack}
            disabled={busy}
            label={t("panel.plugins.perm.hostAck")}
            onChange={(next) => setAck(next)}
          />
        )}
      </div>
    </Modal>
  );
}
