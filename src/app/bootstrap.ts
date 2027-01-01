// app/bootstrap.ts — 新壳启动引导：图标 sprite → 壳偏好/语言/主题 → 内核运行时（gateway+mux+events）→ 宿主桥 →
// ui 服务绑定 → 初始路由/空间。返回 AppServices 与 dispose()；测试可注入 runtime/host/registry 避免碰 Tauri。
// 内核启动态机（starting → ready ⇄ restarting → failed）由 src/kernel/gateway 维护，这里只负责发起 start()。

import { decideOnboarding } from "@/app/onboarding/gate";
import { navigateHash } from "@/app/router/hashRouter";
import type { AppServices } from "@/app/services";
import { createHostApi } from "@/host";
import { narrowHostApi } from "@/host/narrow";
import type { PanelHostApi } from "@/host/types";
import { createKernelRuntime, type KernelRuntime, type KernelRuntimeDeps } from "@/kernel";
import type { JsonObject } from "@/kernel/types";
import { hasMessage, setLocale, t, getLocaleTag } from "@/lib/i18n";
import { defaultRegistry, registerBuiltinPanels } from "@/panels/registry";
import type { PanelError, PanelRegistry } from "@/panels/types";
import { ensureBuiltinPaletteProviders } from "@/shell/paletteBuiltin";
import { loadShellPrefs, saveShellPref } from "@/shell/prefs";
import { resolveCurrentRoute } from "@/shell/route";
import {
  useShellStore,
  type AccentPreset,
  type ShellState,
  type ThemePreference,
} from "@/shell/state/shellStore";
import { createThemeApplier } from "@/shell/theme";
import { bindUiNavigate } from "@/shell/ui-services";
import { installIconSprite } from "@/ui/primitives";

export interface BootstrapOptions {
  runtime?: KernelRuntime;
  runtimeDeps?: KernelRuntimeDeps;
  /** builtin 全量宿主桥（不含 secrets）；缺省 createHostApi()。 */
  host?: PanelHostApi;
  registry?: PanelRegistry;
  doc?: Document;
  win?: Window;
  onErrorReport?: (panelId: string, error: PanelError) => void;
  /** false：不发起 kernel.start()（测试 / 纯浏览器预览）。 */
  autoStart?: boolean;
}

export interface BootstrappedApp {
  services: AppServices;
  dispose(): void;
  /**
   * 启动内核（幂等；autoStart=false 时为空操作）。
   * 迁移首启向导：判定「需要迁移（旧根存在且 v6 未完成）」时 bootstrapApp 不立即启动内核
   * （v6_run/v6_verify 不主动停内核），由 OnboardingGate 在迁移完成 / 用户跳过后调用本函数。
   */
  startKernel(): void;
}

function defaultErrorReport(panelId: string, error: PanelError): void {
  // 兜底：控制台告警（诊断域不可用时仍留痕）。
  console.warn(`[panel:${panelId}] ${error.code}: ${error.message}`);
}

/** diagnostics/reportPanelError 的 panelId 约束：`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`。 */
function sanitizePanelId(panelId: string): string {
  const cleaned = panelId.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  return (cleaned === "" ? "unknown-panel" : cleaned).slice(0, 64);
}

/**
 * 面板错误上报：console.warn + 尽力写入内核诊断域（diagnostics/reportPanelError → mychat_meta.global.diagnostics）。
 * 内核未就绪 / 命名空间不可用时静默失败（不阻塞面板错误边界）；绝不包含凭据。
 */
function createErrorReporter(runtime: KernelRuntime): (panelId: string, error: PanelError) => void {
  return (panelId: string, error: PanelError): void => {
    defaultErrorReport(panelId, error);
    const raw = `${error.code}: ${error.message}`.trim();
    const context: JsonObject = { code: error.code };
    if (error.reportId !== undefined) context["reportId"] = error.reportId;
    const request: JsonObject = {
      panelId: sanitizePanelId(panelId),
      message: raw === "" ? "panel error" : raw.slice(0, 2000),
      context,
      source: "panel-error",
    };
    if (error.stack !== undefined) request["stack"] = error.stack.slice(0, 8000);
    void runtime.client.rpc("diagnostics", "reportPanelError", { request }).catch(() => undefined);
  };
}

/**
 * 启动新壳（不渲染 React）。重复调用会复用 defaultRegistry 与 shellStore（单例），
 * 测试请注入独立 registry/runtime。
 */
export function bootstrapApp(opts: BootstrapOptions = {}): BootstrappedApp {
  const doc = opts.doc ?? document;
  const win = opts.win ?? (typeof window === "undefined" ? undefined : window);

  installIconSprite(doc);

  const registry = opts.registry ?? defaultRegistry;
  if (registry !== defaultRegistry) registerBuiltinPanels(registry, { hasMessage });

  // 壳偏好（旧 localStorage 键兼容读；权威域 mychat_shell 由 W5-E 接管）
  const prefs = loadShellPrefs();
  setLocale(prefs.locale);
  useShellStore.setState({
    theme: prefs.theme,
    accent: prefs.accent,
    sidebarCollapsed: prefs.sidebarCollapsed,
    pinned: prefs.pinned,
    recent: prefs.recent,
  });

  // 主题/空间/强调色 → 文档
  const applier = createThemeApplier(doc, win);
  const applyPrefs = (s: ShellState): void => {
    applier.sync({ theme: s.theme, space: s.space, accent: s.accent });
  };
  applyPrefs(useShellStore.getState());
  const unsubscribeStore = useShellStore.subscribe((state, prev) => {
    if (
      state.theme !== prev.theme ||
      state.space !== prev.space ||
      state.accent !== prev.accent ||
      state.sidebarCollapsed !== prev.sidebarCollapsed ||
      state.pinned !== prev.pinned ||
      state.recent !== prev.recent
    ) {
      applyPrefs(state);
    }
    if (state.theme !== prev.theme) saveShellPref("theme", state.theme satisfies ThemePreference);
    if (state.accent !== prev.accent) saveShellPref("accent", state.accent satisfies AccentPreset);
    if (state.sidebarCollapsed !== prev.sidebarCollapsed)
      saveShellPref("sidebarCollapsed", state.sidebarCollapsed ? "1" : "0");
    if (state.pinned !== prev.pinned) saveShellPref("pinned", JSON.stringify(state.pinned));
    if (state.recent !== prev.recent) saveShellPref("recent", JSON.stringify(state.recent));
  });

  // 内核运行时 + 宿主桥
  const runtime = opts.runtime ?? createKernelRuntime(opts.runtimeDeps ?? {});
  const host = opts.host ?? narrowHostApi(createHostApi(), "builtin");

  // ui 服务：导航绑定 + 内置命令面板 provider
  bindUiNavigate((hash, navOpts) => {
    navigateHash(hash, navOpts ?? {});
  });
  ensureBuiltinPaletteProviders();

  // 初始路由：空 hash → dashboard/回退；跨空间深链自动切空间；记最近访问
  const initialRoute = resolveCurrentRoute(registry);
  const store = useShellStore.getState();
  if (initialRoute.space !== undefined && initialRoute.space !== store.space)
    store.setSpace(initialRoute.space);
  store.pushRecent(initialRoute.panelId);

  const services: AppServices = {
    runtime,
    host,
    registry,
    navigate: navigateHash,
    i18n: {
      t,
      get locale() {
        return getLocaleTag();
      },
    },
    onErrorReport: opts.onErrorReport ?? createErrorReporter(runtime),
  };

  // 启动内核（非阻塞；幂等）：失败时内核态机停在 failed/starting，由顶栏 pill 呈现并可重试。
  let kernelStarted = false;
  const startKernel = (): void => {
    if (opts.autoStart === false || kernelStarted) return;
    kernelStarted = true;
    void runtime.start().catch((err: unknown) => {
      console.warn("[kernel] start failed:", err instanceof Error ? err.message : String(err));
    });
  };
  if (opts.autoStart !== false) {
    // 迁移期不立即启动内核：需迁移时延后到首启向导完成/跳过（OnboardingGate → startKernel）；
    // 不需要迁移（含预检不可用/判定失败）→ 立即启动，行为与既往一致。
    void decideOnboarding(host).then(
      (decision) => {
        if (!decision.needs) startKernel();
      },
      () => {
        startKernel();
      }
    );
  }

  return {
    services,
    dispose() {
      unsubscribeStore();
      applier.dispose();
    },
    startKernel,
  };
}
