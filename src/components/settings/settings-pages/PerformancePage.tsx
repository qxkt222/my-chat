// settings-pages/PerformancePage.tsx — 设置 → 性能诊断（docs/ops-update-contract.md §2.5）
//
// 四块：
//   1. 启动耗时：读 chat_errors.log 尾部 → parsePerfLog 取最后一个采样；
//   2. 包体构成：bundle_breakdown → summarizeBundle；
//   3. 可选组件：components_status / install_component（进度走事件订阅）；
//   4. 自动更新：更新配置（manifest URL + 自动检查开关）、检查/下载/运行安装包、
//      增量更新（进度走事件订阅）。
//
// 刷新时四块并行（Promise.allSettled），单块失败只置该块错误标记，不拖垮整页。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { Badge, type Tone } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { showToast } from "@/components/ui/Toast";
import { OPS_COMPONENTS, type OpsComponentMeta } from "@/lib/ops-meta";
import { PERF_STORES } from "@/lib/perf";
import { formatBytes, parsePerfLog, summarizeBundle, type BundleItem } from "@/lib/perf-report";
import {
  applyIncrementalUpdate,
  bundleBreakdown,
  componentsStatus,
  downloadUpdate,
  getAppVersion,
  installComponent,
  launchInstaller,
  readLogTail,
} from "@/lib/ipc/ops";
import {
  checkForUpdate,
  loadUpdateConfig,
  saveUpdateConfig,
  subscribeComponentProgress,
  subscribeDownloadProgress,
  subscribeIncrementalProgress,
  type DownloadProgress,
  type IncrementalProgress,
  type UpdateCheck,
  type UpdateConfig,
} from "@/lib/updater";

// ── 纯函数小工具 ───────────────────────────────────────────────────────

interface ComponentStatusRow {
  id: string;
  installed: boolean;
  path: string | null;
  bytes: number;
  bundled: boolean;
}

interface BlockErrors {
  startup: boolean;
  bundle: boolean;
  components: boolean;
  version: boolean;
}

const NO_ERRORS: BlockErrors = { startup: false, bundle: false, components: false, version: false };

/** 解析 components_status 返回的 JSON 数组；坏输入返回 null（由调用方标记该块失败）。 */
function parseComponentsStatus(raw: unknown): ComponentStatusRow[] | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: ComponentStatusRow[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec["id"] !== "string") continue;
    out.push({
      id: rec["id"],
      installed: rec["installed"] === true,
      path: typeof rec["path"] === "string" ? rec["path"] : null,
      bytes: typeof rec["bytes"] === "number" && Number.isFinite(rec["bytes"]) ? rec["bytes"] : 0,
      bundled: rec["bundled"] === true,
    });
  }
  return out;
}

/** 解析 apply_incremental_update 的返回 JSON：{ updated: [], skipped: [], bytes }。 */
function parseIncrementalResult(raw: unknown): { updated: number; skipped: number } {
  if (typeof raw !== "string") return { updated: 0, skipped: 0 };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { updated: 0, skipped: 0 };
    }
    const rec = parsed as Record<string, unknown>;
    return {
      updated: Array.isArray(rec["updated"]) ? rec["updated"].length : 0,
      skipped: Array.isArray(rec["skipped"]) ? rec["skipped"].length : 0,
    };
  } catch {
    return { updated: 0, skipped: 0 };
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return String(error);
}

function fmtMs(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return String(Math.round(n * 100) / 100);
}

/** 取 URL 末段作下载文件名；不符合 `[A-Za-z0-9._-]{1,80}` 回退 `update-<version>.bin`。 */
function deriveDest(url: string, latestVersion: string): string {
  let last = "";
  try {
    const parsed = new URL(url);
    const segs = parsed.pathname.split("/");
    last = segs[segs.length - 1] ?? "";
  } catch {
    const withoutQuery = url.split(/[?#]/)[0] ?? "";
    const segs = withoutQuery.split("/");
    last = segs[segs.length - 1] ?? "";
  }
  if (last !== "." && last !== ".." && /^[A-Za-z0-9._-]{1,80}$/.test(last)) return last;
  const fallback = `update-${latestVersion}.bin`;
  if (fallback !== "." && fallback !== ".." && /^[A-Za-z0-9._-]{1,80}$/.test(fallback)) {
    return fallback;
  }
  return "update.bin";
}

const FRONTEND_FIELDS = [
  "page_eval_ms",
  "react_mount_ms",
  "bootstrap_ms",
  "first_frame_ms",
] as const;

// ── 小组件 ─────────────────────────────────────────────────────────────

function MetricRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-sp-3 py-sp-1 text-fs-12">
      <span className="min-w-0 truncate text-ink-dim">{label}</span>
      <span className="shrink-0 font-medium text-ink">{value}</span>
    </div>
  );
}

function BundleSection({
  title,
  total,
  items,
}: {
  title: string;
  total: number;
  items: BundleItem[];
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-sp-3 text-fs-12">
        <span className="text-ink-dim">{title}</span>
        <span className="font-medium text-ink">{formatBytes(total)}</span>
      </div>
      {items.length > 0 && (
        <ul className="mt-sp-1 space-y-sp-1 border-l border-line pl-sp-3">
          {items.map((item) => (
            <li key={item.name} className="flex items-baseline justify-between gap-sp-3 text-fs-12">
              <span className="min-w-0 truncate text-ink-mute">{item.name}</span>
              <span className="shrink-0 text-ink-dim">{formatBytes(item.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProgressBar({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
      <div className="h-full rounded-full bg-blue-500" style={{ width: `${clamped}%` }} />
    </div>
  );
}

// ── 页面 ───────────────────────────────────────────────────────────────

export function PerformancePage() {
  const t = useT();

  const [loading, setLoading] = useState(true);
  const [logText, setLogText] = useState("");
  const [bundleJson, setBundleJson] = useState("");
  const [components, setComponents] = useState<ComponentStatusRow[]>([]);
  const [appVersion, setAppVersion] = useState("");
  const [errors, setErrors] = useState<BlockErrors>(NO_ERRORS);

  const [componentProgress, setComponentProgress] = useState<Record<string, number>>({});
  const [componentUrls, setComponentUrls] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const meta of OPS_COMPONENTS) init[meta.id] = meta.defaultUrl;
    return init;
  });
  const [componentShas, setComponentShas] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const meta of OPS_COMPONENTS) init[meta.id] = meta.defaultSha256;
    return init;
  });
  const [installing, setInstalling] = useState<Record<string, boolean>>({});

  const [updateConfig, setUpdateConfig] = useState<UpdateConfig>({
    manifestUrl: "",
    autoCheck: false,
  });
  const [updateCheck, setUpdateCheck] = useState<UpdateCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [downloadPath, setDownloadPath] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [incrementalBusy, setIncrementalBusy] = useState(false);
  const [incrementalProgress, setIncrementalProgress] = useState<IncrementalProgress | null>(null);

  const mountedRef = useRef(true);

  // 拉取四块数据（不在这里同步 setLoading(true)：首次挂载时 loading 初值即 true，
  // 手动刷新由按钮处理器先置 true；避免 effect 内同步 setState 触发级联渲染）。
  const loadAll = useCallback(async (): Promise<void> => {
    const [logR, bundleR, compsR, verR] = await Promise.allSettled([
      readLogTail("chat_errors.log", 262144),
      bundleBreakdown(),
      componentsStatus(),
      getAppVersion(),
    ]);
    if (!mountedRef.current) return;

    const nextErrors: BlockErrors = { ...NO_ERRORS };

    if (logR.status === "fulfilled" && typeof logR.value === "string") {
      setLogText(logR.value);
    } else {
      setLogText("");
      nextErrors.startup = true;
    }

    if (bundleR.status === "fulfilled" && typeof bundleR.value === "string") {
      setBundleJson(bundleR.value);
      if (summarizeBundle(bundleR.value) === null) nextErrors.bundle = true;
    } else {
      setBundleJson("");
      nextErrors.bundle = true;
    }

    if (compsR.status === "fulfilled") {
      const parsed = parseComponentsStatus(compsR.value);
      if (parsed !== null) setComponents(parsed);
      else nextErrors.components = true;
    } else {
      nextErrors.components = true;
    }

    if (verR.status === "fulfilled" && typeof verR.value === "string" && verR.value.trim() !== "") {
      setAppVersion(verR.value);
    } else {
      nextErrors.version = true;
    }

    setErrors(nextErrors);
    setLoading(false);
  }, []);

  // 首次挂载：刷新四块 + 读取更新配置。
  useEffect(() => {
    mountedRef.current = true;
    // 放到回调里拉取：effect 体内不直接触发 setState（避免级联渲染告警）。
    void Promise.resolve().then(() => loadAll());
    void loadUpdateConfig()
      .then((cfg) => {
        if (mountedRef.current) setUpdateConfig(cfg);
      })
      .catch(() => {
        // 更新配置读取失败保持默认值（空地址 / 不自动检查）
      });
    return () => {
      mountedRef.current = false;
    };
  }, [loadAll]);

  // 订阅进度事件；卸载时取消订阅（unlisten 兼容 sync / async 返回值）。
  useEffect(() => {
    let cancelled = false;
    const disposers: Array<() => unknown> = [];
    const runUnlisten = (un: unknown): void => {
      if (typeof un !== "function") return;
      try {
        Promise.resolve((un as () => unknown)()).catch(() => {
          // 取消订阅失败不影响卸载
        });
      } catch {
        // 同步抛错同样忽略
      }
    };
    const track = (start: () => unknown): void => {
      let pending: unknown;
      try {
        pending = start();
      } catch {
        return;
      }
      if (typeof pending === "function") {
        disposers.push(pending as () => unknown);
        return;
      }
      Promise.resolve(pending)
        .then((un) => {
          if (cancelled) runUnlisten(un);
          else if (typeof un === "function") disposers.push(un as () => unknown);
        })
        .catch(() => {
          // 订阅失败（如无 Tauri 运行时）静默
        });
    };
    track(() =>
      subscribeComponentProgress((p) => {
        setComponentProgress((prev) => ({ ...prev, [p.id]: p.percent }));
      })
    );
    track(() =>
      subscribeDownloadProgress((p) => {
        setDownloadProgress(p);
      })
    );
    track(() =>
      subscribeIncrementalProgress((p) => {
        setIncrementalProgress(p);
      })
    );
    return () => {
      cancelled = true;
      for (const un of disposers) runUnlisten(un);
    };
  }, []);

  const samples = useMemo(() => parsePerfLog(logText), [logText]);
  const sample = samples.length > 0 ? samples[samples.length - 1] : undefined;

  const bundleSummary = useMemo(
    () => (bundleJson === "" ? null : summarizeBundle(bundleJson)),
    [bundleJson]
  );

  const storeEntries = useMemo((): Array<[string, number]> => {
    if (sample === undefined) return [];
    const out: Array<[string, number]> = [];
    const seen = new Set<string>();
    for (const name of PERF_STORES) {
      const key = `${name}_ms`;
      seen.add(key);
      const value = sample.storeMs[key];
      if (typeof value === "number" && value > 0) out.push([name, value]);
    }
    for (const [key, value] of Object.entries(sample.storeMs)) {
      if (seen.has(key) || !(value > 0)) continue;
      out.push([key.replace(/_ms$/, ""), value]);
    }
    return out;
  }, [sample]);

  const handleComponentInstall = useCallback(
    async (meta: OpsComponentMeta): Promise<void> => {
      const id = meta.id;
      setInstalling((prev) => ({ ...prev, [id]: true }));
      setComponentProgress((prev) => ({ ...prev, [id]: 0 }));
      try {
        const raw = await installComponent(id, componentUrls[id] ?? "", componentShas[id] ?? "");
        const parsed = parseComponentsStatus(raw);
        if (parsed !== null) {
          setComponents(parsed);
        } else {
          try {
            const fresh = parseComponentsStatus(await componentsStatus());
            if (fresh !== null) setComponents(fresh);
          } catch {
            // 刷新状态失败不覆盖安装成功提示
          }
        }
        showToast("success", t("performance.component.installSuccess", { name: t(meta.nameKey) }));
      } catch (error: unknown) {
        showToast(
          "error",
          t("performance.component.installFailed", {
            name: t(meta.nameKey),
            error: errorMessage(error),
          })
        );
      } finally {
        setInstalling((prev) => ({ ...prev, [id]: false }));
      }
    },
    [componentShas, componentUrls, t]
  );

  const handleSaveUpdate = async (): Promise<void> => {
    try {
      await saveUpdateConfig(updateConfig);
      showToast("success", t("performance.update.saved"));
    } catch (error: unknown) {
      showToast("error", errorMessage(error));
    }
  };

  const handleCheckUpdate = async (): Promise<void> => {
    setChecking(true);
    setDownloadPath(null);
    setDownloadProgress(null);
    setIncrementalProgress(null);
    try {
      const result = await checkForUpdate(updateConfig.manifestUrl);
      setUpdateCheck(result);
    } catch (error: unknown) {
      setUpdateCheck(null);
      showToast("error", t("performance.update.checkFailed", { error: errorMessage(error) }));
    } finally {
      setChecking(false);
    }
  };

  const handleDownload = async (): Promise<void> => {
    if (updateCheck === null || downloading) return;
    const dest = deriveDest(updateCheck.url, updateCheck.latestVersion);
    setDownloading(true);
    setDownloadProgress(null);
    setDownloadPath(null);
    try {
      const path = await downloadUpdate(updateCheck.url, dest, updateCheck.sha256);
      setDownloadPath(typeof path === "string" ? path : "");
    } catch (error: unknown) {
      showToast("error", t("performance.update.downloadFailed", { error: errorMessage(error) }));
    } finally {
      setDownloading(false);
    }
  };

  const handleLaunchInstaller = async (): Promise<void> => {
    if (downloadPath === null) return;
    try {
      await launchInstaller(downloadPath);
    } catch (error: unknown) {
      showToast("error", t("performance.update.installFailed", { error: errorMessage(error) }));
    }
  };

  const handleIncremental = async (): Promise<void> => {
    if (incrementalBusy) return;
    setIncrementalBusy(true);
    setIncrementalProgress(null);
    try {
      const raw = await applyIncrementalUpdate(updateConfig.manifestUrl.trim());
      const { updated, skipped } = parseIncrementalResult(raw);
      showToast("success", t("performance.update.incrementalDone", { updated, skipped }));
    } catch (error: unknown) {
      showToast("error", t("performance.update.incrementalFailed", { error: errorMessage(error) }));
    } finally {
      setIncrementalBusy(false);
    }
  };

  const bundleTotal =
    bundleSummary === null
      ? 0
      : bundleSummary.exe.bytes +
        bundleSummary.resources.totalBytes +
        bundleSummary.appData.totalBytes;

  return (
    <div
      id="setting-performance"
      data-setting-item
      className="space-y-sp-4"
      data-testid="performance-page"
    >
      <div className="flex items-center justify-between gap-sp-3">
        <span className="text-fs-11 text-ink-mute">{loading ? t("performance.loading") : ""}</span>
        <Button
          data-testid="performance-refresh"
          variant="ghost"
          size="sm"
          loading={loading}
          onClick={() => {
            setLoading(true);
            void loadAll();
          }}
        >
          {t("performance.refresh")}
        </Button>
      </div>

      {/* 1. 启动耗时 */}
      <Card title={t("performance.section.startup")} bodyClassName="space-y-sp-3">
        <div data-testid="perf-startup" className="space-y-sp-3">
          {errors.startup ? (
            <p data-testid="perf-startup-error" className="text-fs-12 text-danger">
              {t("performance.loadFailed")}
            </p>
          ) : sample === undefined ? (
            <EmptyState
              title={t("performance.startup.empty")}
              description={t("performance.startup.hint")}
            />
          ) : (
            <>
              <p className="text-fs-11 text-ink-mute">{t("performance.startup.hint")}</p>
              <div className="rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-1">
                <MetricRow
                  label={t("performance.startup.total")}
                  value={
                    <>
                      <span data-testid="perf-total-ms">{fmtMs(sample.totalMs)}</span> ms
                    </>
                  }
                />
                <MetricRow
                  label={t("performance.startup.preJs")}
                  value={
                    <>
                      <span data-testid="perf-prejs-ms">
                        {fmtMs(sample.totalMs - (sample.shell["nav_ms"] ?? 0))}
                      </span>{" "}
                      ms
                    </>
                  }
                />
              </div>

              {(sample.rustSetup !== undefined || sample.rustPostBuildMs !== undefined) && (
                <div className="space-y-sp-1">
                  <div className="text-fs-12 font-medium text-ink-dim">
                    {t("performance.startup.rustSetup")}
                  </div>
                  <div className="rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-1">
                    {sample.rustPostBuildMs !== undefined && (
                      <MetricRow
                        label="rust_post_build"
                        value={<>{fmtMs(sample.rustPostBuildMs)} ms</>}
                      />
                    )}
                    {Object.entries(sample.rustSetup ?? {}).map(([key, value]) => (
                      <MetricRow key={key} label={key} value={<>{fmtMs(value)} ms</>} />
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-sp-1">
                <div className="text-fs-12 font-medium text-ink-dim">
                  {t("performance.startup.frontend")}
                </div>
                <div className="rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-1">
                  {FRONTEND_FIELDS.map((key) => {
                    const value = sample.shell[key];
                    if (typeof value !== "number") return null;
                    return (
                      <MetricRow
                        key={key}
                        label={key}
                        value={
                          <>
                            <span data-testid={`perf-${key.replace(/_ms$/, "")}`}>
                              {fmtMs(value)}
                            </span>{" "}
                            ms
                          </>
                        }
                      />
                    );
                  })}
                </div>
              </div>

              <div className="space-y-sp-1">
                <div className="text-fs-12 font-medium text-ink-dim">
                  {t("performance.startup.stores")}
                </div>
                {storeEntries.length === 0 ? (
                  <p className="text-fs-11 text-ink-mute">-</p>
                ) : (
                  <div className="rounded-[var(--radius-md)] border border-line px-sp-3 py-sp-1">
                    {storeEntries.map(([name, value]) => (
                      <MetricRow
                        key={name}
                        label={name}
                        value={
                          <>
                            <span data-testid={`perf-store-${name}`}>{fmtMs(value)}</span> ms
                          </>
                        }
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </Card>

      {/* 2. 包体构成 */}
      <Card title={t("performance.section.bundle")} bodyClassName="space-y-sp-3">
        {errors.bundle || bundleSummary === null ? (
          <p data-testid="perf-bundle-error" className="text-fs-12 text-danger">
            {t("performance.loadFailed")}
          </p>
        ) : (
          <div data-testid="perf-bundle" className="space-y-sp-3">
            <div className="space-y-sp-1">
              <div className="text-fs-12 text-ink-dim">{t("performance.bundle.exe")}</div>
              <div className="flex items-baseline justify-between gap-sp-3 text-fs-12">
                <span className="min-w-0 break-all text-ink-mute">
                  {bundleSummary.exe.path || "-"}
                </span>
                <span className="shrink-0 font-medium text-ink">
                  {formatBytes(bundleSummary.exe.bytes)}
                </span>
              </div>
            </div>
            <BundleSection
              title={t("performance.bundle.resources")}
              total={bundleSummary.resources.totalBytes}
              items={bundleSummary.resources.items}
            />
            <BundleSection
              title={t("performance.bundle.appData")}
              total={bundleSummary.appData.totalBytes}
              items={bundleSummary.appData.items}
            />
            <div className="flex items-baseline justify-between gap-sp-3 border-t border-line pt-sp-2 text-fs-12">
              <span className="font-medium text-ink">{t("performance.bundle.total")}</span>
              <span data-testid="perf-bundle-total" className="font-medium text-ink">
                {formatBytes(bundleTotal)}
              </span>
            </div>
          </div>
        )}
      </Card>

      {/* 3. 可选组件 */}
      <Card title={t("performance.section.components")} bodyClassName="space-y-sp-3">
        {errors.components && (
          <p data-testid="component-error" className="text-fs-12 text-danger">
            {t("performance.loadFailed")}
          </p>
        )}
        {OPS_COMPONENTS.map((meta) => {
          const status = components.find((row) => row.id === meta.id);
          const installed = status?.installed === true;
          const bundled = status?.bundled === true;
          const badge: { key: string; tone: Tone } = installed
            ? bundled
              ? { key: "performance.component.bundled", tone: "blue" }
              : { key: "performance.component.installed", tone: "success" }
            : { key: "performance.component.missing", tone: "neutral" };
          const busy = installing[meta.id] === true;
          const percent = componentProgress[meta.id] ?? 0;
          return (
            <div
              key={meta.id}
              data-testid={`component-row-${meta.id}`}
              className="space-y-sp-2 rounded-[var(--radius-md)] border border-line p-sp-3"
            >
              <div className="flex items-start justify-between gap-sp-3">
                <div className="min-w-0">
                  <div className="text-fs-13 font-medium text-ink">{t(meta.nameKey)}</div>
                  <div className="text-fs-11 text-ink-mute">{t(meta.descKey)}</div>
                </div>
                <div className="flex shrink-0 items-center gap-sp-2">
                  <Badge tone={badge.tone}>{t(badge.key)}</Badge>
                  <span
                    data-testid={`component-bytes-${meta.id}`}
                    className="text-fs-11 text-ink-mute"
                  >
                    {formatBytes(status?.bytes ?? 0)}
                  </span>
                </div>
              </div>
              <div className="grid gap-sp-2 md:grid-cols-2">
                <Input
                  data-testid={`component-url-${meta.id}`}
                  aria-label={`${t("performance.component.urlLabel")} ${t(meta.nameKey)}`}
                  placeholder={t("performance.component.urlLabel")}
                  value={componentUrls[meta.id] ?? ""}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => {
                    const value = e.target.value;
                    setComponentUrls((prev) => ({ ...prev, [meta.id]: value }));
                  }}
                />
                <Input
                  data-testid={`component-sha-${meta.id}`}
                  aria-label={`${t("performance.component.shaLabel")} ${t(meta.nameKey)}`}
                  placeholder={t("performance.component.shaLabel")}
                  value={componentShas[meta.id] ?? ""}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => {
                    const value = e.target.value;
                    setComponentShas((prev) => ({ ...prev, [meta.id]: value }));
                  }}
                />
              </div>
              <div className="flex items-center gap-sp-2">
                <Button
                  data-testid={`component-install-${meta.id}`}
                  size="sm"
                  loading={busy}
                  disabled={busy}
                  onClick={() => {
                    void handleComponentInstall(meta);
                  }}
                >
                  {busy
                    ? t("performance.component.installing")
                    : t("performance.component.install")}
                </Button>
                {busy && (
                  <>
                    <span
                      data-testid={`component-progress-${meta.id}`}
                      className="text-fs-11 text-ink-dim"
                    >
                      {t("performance.percent", { percent })}
                    </span>
                    <div className="min-w-[80px] flex-1">
                      <ProgressBar percent={percent} />
                    </div>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </Card>

      {/* 4. 自动更新 */}
      <Card title={t("performance.section.update")} bodyClassName="space-y-sp-3">
        <div className="flex items-center gap-sp-2 text-fs-13">
          <span className="text-ink-mute">{t("performance.update.current")}</span>
          <span
            data-testid="perf-app-version"
            className={errors.version ? "text-danger" : "font-medium text-ink"}
          >
            {errors.version
              ? t("performance.loadFailed")
              : appVersion || t("performance.unavailable")}
          </span>
        </div>

        <div className="max-w-[560px] space-y-sp-2">
          <Input
            data-testid="perf-update-manifest-url"
            aria-label={t("performance.update.manifestUrl")}
            placeholder="https://"
            value={updateConfig.manifestUrl}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              const value = e.target.value;
              setUpdateConfig((prev) => ({ ...prev, manifestUrl: value }));
            }}
          />
          <div className="flex items-center gap-sp-2">
            <Switch
              ariaLabel={t("performance.update.autoCheck")}
              checked={updateConfig.autoCheck}
              onChange={(checked) => {
                setUpdateConfig((prev) => ({ ...prev, autoCheck: checked }));
              }}
            />
            <span className="text-fs-12 text-ink-dim">{t("performance.update.autoCheck")}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-sp-2">
          <Button
            data-testid="perf-update-save"
            variant="ghost"
            size="sm"
            onClick={() => {
              void handleSaveUpdate();
            }}
          >
            {t("performance.update.save")}
          </Button>
          <Button
            data-testid="perf-update-check"
            size="sm"
            loading={checking}
            onClick={() => {
              void handleCheckUpdate();
            }}
          >
            {checking ? t("performance.update.checking") : t("performance.update.check")}
          </Button>
        </div>

        {updateCheck !== null && (
          <div className="space-y-sp-2 rounded-[var(--radius-md)] border border-line p-sp-3">
            {updateCheck.hasUpdate ? (
              <>
                <p data-testid="update-result" className="text-fs-13 font-medium text-ink">
                  {t("performance.update.found", { version: updateCheck.latestVersion })}
                </p>
                {updateCheck.notes !== "" && (
                  <div className="space-y-sp-1">
                    <div className="text-fs-12 text-ink-dim">{t("performance.update.notes")}</div>
                    <pre
                      data-testid="update-notes"
                      className="whitespace-pre-wrap break-words font-sans text-fs-12 text-ink-mute"
                    >
                      {updateCheck.notes}
                    </pre>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-sp-2">
                  <Button
                    data-testid="perf-update-download"
                    size="sm"
                    loading={downloading}
                    onClick={() => {
                      void handleDownload();
                    }}
                  >
                    {t("performance.update.download")}
                  </Button>
                  {downloading && (
                    <span
                      data-testid="update-download-progress"
                      className="text-fs-12 text-ink-dim"
                    >
                      {t("performance.update.downloading")}{" "}
                      {t("performance.percent", { percent: downloadProgress?.percent ?? 0 })}
                    </span>
                  )}
                </div>
                {downloading && <ProgressBar percent={downloadProgress?.percent ?? 0} />}
                {downloadPath !== null && (
                  <div data-testid="update-downloaded" className="space-y-sp-1">
                    <p className="text-fs-12 text-ink-dim">{t("performance.update.downloaded")}</p>
                    <p className="break-all text-fs-11 text-ink-mute">{downloadPath}</p>
                    <Button
                      data-testid="perf-update-install"
                      size="sm"
                      onClick={() => {
                        void handleLaunchInstaller();
                      }}
                    >
                      {t("performance.update.install")}
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <p data-testid="update-result" className="text-fs-13 font-medium text-ink">
                {t("performance.update.upToDate")}
              </p>
            )}
          </div>
        )}

        <div className="space-y-sp-2 border-t border-line pt-sp-3">
          <div className="flex flex-wrap items-center gap-sp-2">
            <Button
              data-testid="perf-update-incremental"
              variant="ghost"
              size="sm"
              loading={incrementalBusy}
              onClick={() => {
                void handleIncremental();
              }}
            >
              {t("performance.update.incremental")}
            </Button>
          </div>
          <p className="text-fs-11 text-ink-mute">{t("performance.update.incrementalHint")}</p>
          {incrementalBusy && (
            <div data-testid="update-incremental-progress" className="space-y-sp-1">
              <span className="text-fs-12 text-ink-dim">
                {incrementalProgress?.done ?? 0}/{incrementalProgress?.total ?? 0}
                {incrementalProgress !== null && incrementalProgress.current !== ""
                  ? ` · ${incrementalProgress.current}`
                  : ""}
              </span>
              <ProgressBar
                percent={
                  incrementalProgress !== null && incrementalProgress.total > 0
                    ? (incrementalProgress.done / incrementalProgress.total) * 100
                    : 0
                }
              />
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

export default PerformancePage;
