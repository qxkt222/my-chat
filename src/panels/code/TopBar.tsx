// panels/code/TopBar.tsx — 顶栏：面包屑路径（工作区 / 目录 / 文件）、权限预设下拉、运行按钮。
// 「运行」= 让绑定的编码助手（mychat-code 会话）运行/检查当前文件——终端输入上行未暴露时的降级路径。

import type { ReactNode } from "react";
import { Button } from "@/ui/primitives";
import type { CodeController } from "./useCode";
import css from "./code.module.css";

export interface PermissionSelectProps {
  c: CodeController;
  testId: string;
  labelKey: string;
}

/** 权限预设下拉（顶栏与助手侧栏共用；值与 DSH permissionPresets 同源）。 */
export function PermissionSelect(props: PermissionSelectProps): ReactNode {
  const { c, testId, labelKey } = props;
  const t = c.t;
  const value = c.effectivePermission === "" ? "__default__" : c.effectivePermission;
  const options = c.catalog.options;
  return (
    <label className={css.selectLabel}>
      <span>{t(labelKey)}</span>
      <select
        className={css.select}
        value={value}
        aria-label={t(labelKey)}
        data-testid={testId}
        onChange={(e) => {
          const next = e.currentTarget.value;
          if (next === "__default__") return;
          void c.selectPermission(next);
        }}
      >
        {value === "__default__" && <option value="__default__">—</option>}
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface TopBarProps {
  c: CodeController;
}

export function TopBar(props: TopBarProps): ReactNode {
  const { c } = props;
  const t = c.t;
  const tab = c.activeTab;
  const segments = tab === null ? [] : tab.rel.split("/").filter((s) => s !== "");
  const reason = c.runDisabledReason;
  const runTitle =
    reason === "ok"
      ? t("panel.code.topbar.runTitle")
      : reason === "no-file"
        ? t("panel.code.topbar.runDisabledNoFile")
        : reason === "no-session"
          ? t("panel.code.topbar.runDisabledNoSession")
          : t("panel.code.assistant.sending");
  return (
    <header
      className={css.topbar}
      data-testid="code-topbar"
      aria-label={t("panel.code.topbar.label")}
    >
      <nav
        className={css.breadcrumb}
        aria-label={t("panel.code.topbar.breadcrumb")}
        data-testid="code-breadcrumb"
      >
        <span className={css.crumbRoot}>
          {c.activeWorkspace !== null ? c.activeWorkspace.title : t("panel.code.workspace.label")}
        </span>
        {segments.map((seg, i) => (
          <span key={`${seg}-${i}`} className={css.crumb}>
            <span className={css.crumbSep} aria-hidden="true">
              /
            </span>
            <span className={i === segments.length - 1 ? css.crumbLeaf : css.crumbDir}>{seg}</span>
          </span>
        ))}
      </nav>
      <div className={css.topbarRight}>
        <PermissionSelect
          c={c}
          testId="code-permission-select"
          labelKey="panel.code.topbar.permission"
        />
        <Button
          variant="primary"
          size="sm"
          data-testid="code-run"
          disabled={reason !== "ok"}
          title={runTitle}
          onClick={() => {
            void c.runActiveFile();
          }}
        >
          {t("panel.code.topbar.run")}
        </Button>
      </div>
    </header>
  );
}
