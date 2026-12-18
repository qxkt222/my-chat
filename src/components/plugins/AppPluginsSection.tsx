// components/plugins/AppPluginsSection.tsx — Plugins 面板「应用插件」区块
//
// 列出所有面板插件（内置 19 个 + user 外部插件，来自 registry），展示运行时状态/错误摘要、
// 来源徽标、权限徽标，提供开关（关 → disable，开 → enable 热开启）与 pending-restart 的
// 「重启启用」按钮；user 插件行追加导出 / 删除；标题行右侧提供导入 .mychat-plugin。
// legacy 声明式插件列表由 PluginsPanelBody 继续渲染，本组件只负责 App Plugin 区块。

import { useState } from "react";
import { Download, RefreshCw, Trash2, Upload } from "lucide-react";
import type { Tone } from "@/components/ui/Badge";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { showToast } from "@/components/ui/Toast";
import { restartApp } from "@/lib/ipc/app";
import { deleteItem, getAppDir, pickFile } from "@/lib/ipc/fs";
import { useT } from "@/lib/i18n";
import { isPluginPermission, PERMISSION_LABEL_KEY } from "@/plugins/permissions";
import { exportUserPlugin, importUserPluginZip } from "@/plugins/plugin-archive";
import { listPanelPlugins } from "@/plugins/registry";
import { resolvePluginIcon } from "@/plugins/icons";
import type { PluginStatus } from "@/plugins/types";
import { useRegistryVersion } from "@/router/routes";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

function badgeFor(status: PluginStatus, isEnabled: boolean): { tone: Tone; labelKey: string } {
  if (!isEnabled) return { tone: "neutral", labelKey: "plugins.app.status.disabled" };
  switch (status) {
    case "loading":
      return { tone: "blue", labelKey: "plugins.app.status.loading" };
    case "active":
      return { tone: "success", labelKey: "plugins.app.status.active" };
    case "failed":
      return { tone: "danger", labelKey: "plugins.app.status.failed" };
    case "pending-restart":
      return { tone: "warning", labelKey: "plugins.app.status.pendingRestart" };
    case "idle":
    default:
      return { tone: "neutral", labelKey: "plugins.app.status.idle" };
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 错误文本含「正常模式」时附上切换插件模式的提示（与向导同款判断）。 */
function withModeHint(t: (key: string) => string, msg: string): string {
  return msg.includes("正常模式") ? `${msg}（${t("plugins.modeHint")}）` : msg;
}

function permissionLabel(p: string): string {
  return isPluginPermission(p) ? PERMISSION_LABEL_KEY[p] : p;
}

export function AppPluginsSection() {
  const t = useT();
  useRegistryVersion();
  const enabled = usePluginRuntimeStore((s) => s.enabled);
  const statusMap = usePluginRuntimeStore((s) => s.status);
  const errors = usePluginRuntimeStore((s) => s.errors);
  const pendingRestart = usePluginRuntimeStore((s) => s.pendingRestart);
  const enable = usePluginRuntimeStore((s) => s.enable);
  const disable = usePluginRuntimeStore((s) => s.disable);
  const [restarting, setRestarting] = useState<Record<string, boolean>>({});
  const [importing, setImporting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const plugins = listPanelPlugins();

  const handleRestart = async (id: string) => {
    setRestarting((prev) => ({ ...prev, [id]: true }));
    try {
      await restartApp();
    } catch {
      // 重启失败允许再次点击（真实重启成功时进程被替换，不会走到这里）
      setRestarting((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const handleImport = async () => {
    // 非插件模式提前拒绝：不必先弹系统文件对话框、选完才报错。
    // 用 loaded 门控：app_mode 尚未加载完成时不拦截（真实应用启动时已加载）。
    const appMode = useAppModeStore.getState();
    if (appMode.loaded && appMode.mode !== "plugin") {
      showToast("error", t("plugins.importFailed", { error: t("plugins.modeHint") }));
      return;
    }
    try {
      const path = await pickFile("插件包", ["mychat-plugin", "zip"]);
      if (!path) return;
      setImporting(true);
      const res = await importUserPluginZip(path);
      if (res.ok) {
        const scan = await usePluginRuntimeStore.getState().rescanUserPlugins();
        const base = t("plugins.importSuccess", { name: res.id });
        if (scan.errors.length > 0) {
          showToast("error", `${base}：${withModeHint(t, scan.errors[0] ?? "")}`);
        } else {
          showToast("success", base);
        }
      } else {
        showToast("error", t("plugins.importFailed", { error: withModeHint(t, res.error) }));
      }
    } catch (err) {
      showToast("error", t("plugins.importFailed", { error: withModeHint(t, errorMessage(err)) }));
    } finally {
      setImporting(false);
    }
  };

  const handleExport = async (id: string) => {
    setBusyId(id);
    try {
      const res = await exportUserPlugin(id);
      if (res.ok) {
        showToast("success", t("plugins.exportSuccess", { path: res.path }));
      } else {
        showToast("error", t("plugins.exportFailed", { error: withModeHint(t, res.error) }));
      }
    } catch (err) {
      showToast("error", t("plugins.exportFailed", { error: withModeHint(t, errorMessage(err)) }));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string, name: string) => {
    const confirmed = await askConfirm(t("plugins.deletePluginConfirm", { name }));
    if (!confirmed) return;
    setBusyId(id);
    try {
      const appDir = (await getAppDir()).replace(/[\\/]+$/, "");
      await deleteItem(`${appDir}/plugins/${id}`);
      await usePluginRuntimeStore.getState().rescanUserPlugins();
      showToast("success", t("plugins.deletedPlugin", { name }));
    } catch (err) {
      showToast(
        "error",
        t("plugins.deletePluginFailed", { error: withModeHint(t, errorMessage(err)) })
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      data-testid="app-plugins-section"
      className="flex flex-col gap-sp-3 rounded-[var(--radius-md)] border border-line bg-surface p-sp-3"
    >
      <div className="flex flex-wrap items-center gap-sp-2">
        <h3 className="text-fs-13 font-semibold text-ink">{t("plugins.app.title")}</h3>
        <span className="text-fs-11 text-ink-mute">· {plugins.length}</span>
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          data-testid="app-plugins-import"
          loading={importing}
          icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={() => {
            void handleImport();
          }}
        >
          {t("plugins.importPlugin")}
        </Button>
      </div>
      <p className="text-fs-11 text-ink-mute">{t("plugins.app.desc")}</p>

      <div className="flex flex-col gap-sp-2">
        {plugins.map((plugin) => {
          const id = plugin.manifest.id;
          const panel = plugin.manifest.panel;
          const Icon = resolvePluginIcon(plugin.manifest.icon);
          const name = panel?.labelKey ? t(panel.labelKey) : plugin.manifest.name;
          const isUser = plugin.source === "user";
          const isEnabled = enabled[id] !== false;
          const status: PluginStatus = statusMap[id] ?? "idle";
          const pending = pendingRestart[id] === true || status === "pending-restart";
          const failed = status === "failed";
          const error = errors[id];
          const badge = badgeFor(status, isEnabled);
          const isRestarting = restarting[id] === true;
          const locked = panel?.disableable === false;
          const permissions = plugin.manifest.permissions ?? [];
          const busy = busyId === id;

          return (
            <div
              key={id}
              data-testid="app-plugin-row"
              data-plugin-id={id}
              className="flex items-start gap-sp-3 rounded-[var(--radius-sm)] border border-line bg-surface-2 px-sp-3 py-sp-2"
            >
              <span className="mt-[2px] shrink-0 text-ink-dim">
                <Icon aria-hidden="true" className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-sp-2">
                  <span className="text-fs-13 font-semibold text-ink">{name}</span>
                  <Badge tone={badge.tone}>{t(badge.labelKey)}</Badge>
                  {isUser ? (
                    <Badge tone="blue">{t("plugins.source.user")}</Badge>
                  ) : (
                    <Badge tone="neutral">{t("plugins.app.builtin")}</Badge>
                  )}
                  {permissions.map((p) => (
                    <Badge key={p} tone="neutral">
                      {t(permissionLabel(p))}
                    </Badge>
                  ))}
                </div>
                {(pending || failed) && error && (
                  <p
                    data-testid="app-plugin-error"
                    className="mt-sp-1 break-all rounded-[var(--radius-sm)] border border-danger bg-danger-bg px-sp-2 py-sp-1 text-fs-11 text-danger"
                  >
                    {t("plugins.app.error")}: {error}
                  </p>
                )}
                {locked && (
                  <p data-testid="app-plugin-locked" className="mt-sp-1 text-fs-11 text-ink-mute">
                    {t("plugins.app.locked")}
                  </p>
                )}
                {pending && (
                  <div className="mt-sp-2 flex items-center gap-sp-2">
                    <Button
                      size="sm"
                      variant="accent"
                      icon={<RefreshCw className="h-3.5 w-3.5" />}
                      disabled={isRestarting}
                      onClick={() => void handleRestart(id)}
                    >
                      {isRestarting ? t("plugins.app.restarting") : t("plugins.app.restart")}
                    </Button>
                  </div>
                )}
                {isUser && (
                  <div className="mt-sp-2 flex flex-wrap items-center gap-sp-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`app-plugin-export-${id}`}
                      disabled={busy}
                      icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => {
                        void handleExport(id);
                      }}
                    >
                      {t("plugins.exportPlugin")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`app-plugin-delete-${id}`}
                      disabled={busy}
                      icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                      onClick={() => {
                        void handleDelete(id, name);
                      }}
                    >
                      {t("plugins.deletePlugin")}
                    </Button>
                  </div>
                )}
              </div>
              <Switch
                checked={isEnabled}
                disabled={locked}
                onChange={(next) => {
                  if (locked) return;
                  if (next) void enable(id);
                  else disable(id);
                }}
                ariaLabel={name}
                size="sm"
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default AppPluginsSection;
