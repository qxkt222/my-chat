// components/plugins/PluginDebugSection.tsx — Plugins 面板「调试」Tab（契约 §6.3）
//
// 只读展示 + 运维操作：
//   · 工具栏：重新扫描用户插件 / 导入 .mychat-plugin；
//   · 插件表：id / 名称 / 来源 / 状态 / 启用 / 错误 / 权限 / 命令数 / 工具数 / 导出 / 删除；
//   · 已注册命令与工具清单（来自 registry.listCommands / listTools）；
//   · 最近插件报告（plugin-hot-start / plugin-load-error，各取 10 份，坏 JSON 跳过）。
//
// 依赖：usePluginRuntimeStore、registry、routes(useRegistryVersion)、plugin-archive、reports、fs。

import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw, Trash2, Upload } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { showToast } from "@/components/ui/Toast";
import { useT } from "@/lib/i18n";
import { deleteItem, getAppDir, listDir, pickFile, readFile } from "@/lib/ipc/fs";
import { resolveReportsDir } from "@/lib/reports";
import { exportUserPlugin, importUserPluginZip } from "@/plugins/plugin-archive";
import { isPluginPermission, PERMISSION_LABEL_KEY } from "@/plugins/permissions";
import { listCommands, listPlugins, listTools } from "@/plugins/registry";
import type { PluginStatus } from "@/plugins/types";
import { useRegistryVersion } from "@/router/routes";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { usePluginRuntimeStore } from "@/stores/usePluginRuntimeStore";

const STATUS_LABEL_KEY: Record<PluginStatus, string> = {
  idle: "plugins.app.status.idle",
  loading: "plugins.app.status.loading",
  active: "plugins.app.status.active",
  failed: "plugins.app.status.failed",
  "pending-restart": "plugins.app.status.pendingRestart",
};

const DEBUG_REPORT_CATEGORIES = ["plugin-hot-start", "plugin-load-error"] as const;
const REPORT_PICK_LIMIT = 10;

interface DebugReportItem {
  category: string;
  pluginId: string;
  time: number;
  stage: string;
  message: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 错误文本含「正常模式」时附上切换插件模式的提示（与向导同款判断）。 */
function withModeHint(t: (key: string) => string, msg: string): string {
  return msg.includes("正常模式") ? `${msg}（${t("plugins.modeHint")}）` : msg;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripTrailingSlash(dir: string): string {
  return dir.replace(/[\\/]+$/, "");
}

function permissionLabel(p: string): string {
  return isPluginPermission(p) ? PERMISSION_LABEL_KEY[p] : p;
}

export function PluginDebugSection() {
  const t = useT();
  const version = useRegistryVersion();
  const enabled = usePluginRuntimeStore((s) => s.enabled);
  const statusMap = usePluginRuntimeStore((s) => s.status);
  const errors = usePluginRuntimeStore((s) => s.errors);
  const pendingRestart = usePluginRuntimeStore((s) => s.pendingRestart);

  const [importing, setImporting] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reports, setReports] = useState<DebugReportItem[]>([]);

  const plugins = listPlugins();
  const commands = listCommands();
  const tools = listTools();

  useEffect(() => {
    let cancelled = false;
    const loadReports = async () => {
      const items: DebugReportItem[] = [];
      try {
        const base = await resolveReportsDir();
        for (const category of DEBUG_REPORT_CATEGORIES) {
          let names: string[] = [];
          try {
            const listed = await listDir(`${base}/${category}`);
            names = Array.isArray(listed) ? listed.filter((n) => typeof n === "string") : [];
          } catch {
            names = [];
          }
          const picked = [...names].sort().reverse().slice(0, REPORT_PICK_LIMIT);
          for (const name of picked) {
            try {
              const text = await readFile(`${base}/${category}/${name}`);
              const parsed: unknown = JSON.parse(text);
              if (!isRecord(parsed)) continue;
              items.push({
                category,
                pluginId: typeof parsed["pluginId"] === "string" ? parsed["pluginId"] : "",
                time: typeof parsed["time"] === "number" ? parsed["time"] : 0,
                stage: typeof parsed["stage"] === "string" ? parsed["stage"] : "",
                message: typeof parsed["message"] === "string" ? parsed["message"] : "",
              });
            } catch {
              // 坏 JSON / 读失败：跳过该条
            }
          }
        }
      } catch {
        // 报告目录不可用：按空列表处理
      }
      items.sort((a, b) => b.time - a.time);
      if (!cancelled) setReports(items);
    };
    void loadReports();
    return () => {
      cancelled = true;
    };
    // 热开启失败会写 plugin-hot-start 报告但不 bump registry version；
    // 订阅 store 的 enabled/status/errors/pendingRestart，状态变化后自动重拉报告。
  }, [version, enabled, statusMap, errors, pendingRestart]);

  const handleRescan = useCallback(async () => {
    setRescanning(true);
    try {
      const res = await usePluginRuntimeStore.getState().rescanUserPlugins();
      const base = t("plugins.rescanDone", { count: res.count });
      if (res.errors.length > 0) {
        showToast("error", `${base}：${res.errors[0] ?? ""}`);
      } else {
        showToast("success", base);
      }
    } catch (err) {
      showToast("error", t("plugins.rescanFailed", { error: errorMessage(err) }));
    } finally {
      setRescanning(false);
    }
  }, [t]);

  const handleImport = useCallback(async () => {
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
  }, [t]);

  const handleExport = useCallback(
    async (id: string) => {
      setBusyId(id);
      try {
        const res = await exportUserPlugin(id);
        if (res.ok) {
          showToast("success", t("plugins.exportSuccess", { path: res.path }));
        } else {
          showToast("error", t("plugins.exportFailed", { error: withModeHint(t, res.error) }));
        }
      } catch (err) {
        showToast(
          "error",
          t("plugins.exportFailed", { error: withModeHint(t, errorMessage(err)) })
        );
      } finally {
        setBusyId(null);
      }
    },
    [t]
  );

  const handleDelete = useCallback(
    async (id: string, name: string) => {
      const confirmed = await askConfirm(t("plugins.deletePluginConfirm", { name }));
      if (!confirmed) return;
      setBusyId(id);
      try {
        const appDir = stripTrailingSlash(await getAppDir());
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
    },
    [t]
  );

  return (
    <section data-testid="plugin-debug-section" className="flex flex-col gap-sp-4">
      <div className="flex flex-wrap items-center gap-sp-2">
        <h3 className="text-fs-14 font-semibold text-ink">{t("plugins.debug.title")}</h3>
        <div className="ml-auto flex flex-wrap items-center gap-sp-2">
          <Button
            size="sm"
            variant="ghost"
            data-testid="debug-rescan"
            loading={rescanning}
            icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => {
              void handleRescan();
            }}
          >
            {t("plugins.rescan")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            data-testid="debug-import"
            loading={importing}
            icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={() => {
              void handleImport();
            }}
          >
            {t("plugins.importPlugin")}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-sp-2">
        {plugins.map((plugin) => {
          const manifest = plugin.manifest;
          const id = manifest.id;
          const source = plugin.source === "user" ? "user" : "builtin";
          const isUser = source === "user";
          const panel = manifest.panel;
          const name = panel?.labelKey ? t(panel.labelKey) : manifest.name;
          const isEnabled = enabled[id] !== false;
          const status: PluginStatus = statusMap[id] ?? "idle";
          const error = errors[id];
          const pending = pendingRestart[id] === true;
          const perms = manifest.permissions ?? [];
          const cmdCount = commands.filter((c) => c.pluginId === id).length;
          const toolCount = tools.filter((x) => x.pluginId === id).length;
          const busy = busyId === id;

          return (
            <div
              key={id}
              data-testid="debug-plugin-row"
              data-plugin-id={id}
              className="flex flex-col gap-sp-1 rounded-[var(--radius-sm)] border border-line bg-surface-2 px-sp-3 py-sp-2"
            >
              <div className="flex flex-wrap items-center gap-sp-2">
                <span className="font-mono text-fs-12 text-ink-dim">{id}</span>
                <span className="text-fs-13 font-semibold text-ink">{name}</span>
                <Badge tone={isUser ? "blue" : "neutral"}>
                  {isUser ? t("plugins.source.user") : t("plugins.source.builtin")}
                </Badge>
                <Badge tone={isEnabled ? "success" : "neutral"}>
                  {t(STATUS_LABEL_KEY[status])}
                </Badge>
                <span data-testid="debug-plugin-enabled" className="text-fs-11 text-ink-mute">
                  {isEnabled ? t("plugins.app.status.active") : t("plugins.app.status.disabled")}
                </span>
                {pending && (
                  <span data-testid="debug-plugin-pending" className="text-fs-11 text-warning">
                    {t("plugins.app.status.pendingRestart")}
                  </span>
                )}
                <span data-testid="debug-plugin-counts" className="text-fs-11 text-ink-mute">
                  {t("plugins.debug.commands")} {cmdCount} · {t("plugins.debug.tools")} {toolCount}
                </span>
                {isUser && (
                  <div className="ml-auto flex items-center gap-sp-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`debug-export-${id}`}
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
                      data-testid={`debug-delete-${id}`}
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
              {perms.length > 0 && (
                <div
                  data-testid="debug-plugin-permissions"
                  className="flex flex-wrap items-center gap-sp-1"
                >
                  {perms.map((p) => (
                    <Badge key={p} tone="neutral">
                      {t(permissionLabel(p))}
                    </Badge>
                  ))}
                </div>
              )}
              {error && (
                <p data-testid="debug-plugin-error" className="break-all text-fs-11 text-danger">
                  {error}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-col gap-sp-2">
        <h4 className="text-fs-13 font-semibold text-ink">{t("plugins.debug.commands")}</h4>
        <div
          data-testid="debug-commands"
          className="flex flex-col gap-sp-1 rounded-[var(--radius-sm)] border border-line bg-surface-2 px-sp-3 py-sp-2"
        >
          {commands.length === 0 ? (
            <p className="text-fs-11 text-ink-mute">{t("plugins.debug.empty")}</p>
          ) : (
            commands.map(({ pluginId, command }) => {
              const title = command.title.includes(".") ? t(command.title) : command.title;
              return (
                <div
                  key={`${pluginId}.${command.id}`}
                  data-testid="debug-command-row"
                  className="text-fs-11 text-ink-dim"
                >
                  {`${pluginId}.${command.id} — ${title}`}
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="flex flex-col gap-sp-2">
        <h4 className="text-fs-13 font-semibold text-ink">{t("plugins.debug.tools")}</h4>
        <div
          data-testid="debug-tools"
          className="flex flex-col gap-sp-1 rounded-[var(--radius-sm)] border border-line bg-surface-2 px-sp-3 py-sp-2"
        >
          {tools.length === 0 ? (
            <p className="text-fs-11 text-ink-mute">{t("plugins.debug.empty")}</p>
          ) : (
            tools.map(({ pluginId, tool }) => (
              <div
                key={`${pluginId}/${tool.name}`}
                data-testid="debug-tool-row"
                className="text-fs-11 text-ink-dim"
              >
                {`${pluginId}/${tool.name} — ${tool.description}`}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="flex flex-col gap-sp-2">
        <h4 className="text-fs-13 font-semibold text-ink">{t("plugins.debug.reports")}</h4>
        <div
          data-testid="debug-reports"
          className="flex flex-col gap-sp-1 rounded-[var(--radius-sm)] border border-line bg-surface-2 px-sp-3 py-sp-2"
        >
          {reports.length === 0 ? (
            <p className="text-fs-11 text-ink-mute">{t("plugins.debug.empty")}</p>
          ) : (
            reports.map((r, index) => (
              <div
                key={`${r.category}-${r.pluginId}-${r.time}-${index}`}
                data-testid="debug-report-row"
                className="break-all text-fs-11 text-ink-dim"
              >
                {`${r.time} · ${r.pluginId} · ${r.stage} · ${r.message}`}
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

export default PluginDebugSection;
