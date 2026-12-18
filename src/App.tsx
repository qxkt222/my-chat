import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useThemeStore } from "./stores/useThemeStore";
import { useConversationStore } from "./stores/useConversationStore";
import { useSettingsStore } from "./stores/useSettingsStore";
import { useSkillStore } from "./stores/useSkillStore";
import { useKnowledgeStore } from "./stores/useKnowledgeStore";
import { useAdapterStore } from "./stores/useAdapterStore";
import { useMemoryStore } from "./stores/useMemoryStore";
import { useCharacterStore } from "./stores/useCharacterStore";
import { useTranslateStore } from "./stores/useTranslateStore";
import { useLlamaStore } from "./stores/useLlamaStore";
import { usePluginStore } from "./stores/usePluginStore";
import { usePluginRuntimeStore } from "./stores/usePluginRuntimeStore";
import { useAppModeStore } from "./stores/useAppModeStore";
import { useCategoryShellStore } from "./stores/useCategoryShellStore";
import { useChatStore } from "./stores/useChatStore";
import { useAppConfigStore, applyFontSize } from "./stores/useAppConfigStore";
import { AppShell } from "./components/layout/AppShell";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { CommandPalette } from "./components/ui/CommandPalette";
import { McpPermissionDialog } from "./components/settings/McpPermissionDialog";
import { ToastContainer } from "./components/ui/Toast";
import { ConfirmDialogHost } from "./components/ui/ConfirmDialog";
import { useKeyboardShortcuts, buildPanelShortcuts } from "./hooks/useKeyboardShortcuts";
import { useNavStore } from "./router/useNavStore";
import { getSubModels, getCachedModels } from "./lib/model-presets";
import { useT, t as tStatic } from "./lib/i18n";
import { showToast } from "./components/ui/Toast";
import { logDiag, protectionStatus } from "./lib/tauri";
import { loadReportsConfig, writeBaselineReport } from "./lib/reports";
import { runBaseline } from "./lib/baseline";
import { flushPerf, markPerf, measurePerf } from "./lib/perf";
import { maybeAutoCheckUpdate } from "./lib/updater";

// 独立游戏窗口（/#/games?play=<id>&standalone=1）：懒加载，避免把内置游戏拉进主包。
const StandaloneGameView = lazy(() =>
  import("@/games/ui/StandaloneGameView").then((m) => ({ default: m.StandaloneGameView }))
);

/**
 * 保护状态检查（契约 §2.4）：bootstrap 期间 `<ToastContainer />` 尚未挂载，
 * 这里只把 readonly + violations 结果暂存起来；真正的 toast 在 loading→false
 * 后的首帧 effect（rAF finish，ToastContainer 已挂载）里发出，避免被丢弃。
 * 失败不阻塞启动、不打扰用户。
 */
let pendingProtectionToast: string | null = null;

/** 模块级一次性标志：StrictMode effect 双跑 / loading 反复切换也只运行一次基准测试。 */
let baselineStarted = false;

/** 测试用：重置模块级启动状态（baselineStarted / 待发的只读提示）。 */
export function __resetAppStartupStateForTests(): void {
  baselineStarted = false;
  pendingProtectionToast = null;
}

/** 把 status.json 的 violations 拼成 `path(reason)` 列表（供只读提示展示）。 */
function formatProtectionViolations(violations: unknown): string {
  if (!Array.isArray(violations)) return "";
  const parts: string[] = [];
  for (const item of violations) {
    if (item === null || typeof item !== "object") continue;
    const path = (item as { path?: unknown }).path;
    const reason = (item as { reason?: unknown }).reason;
    if (typeof path !== "string" || path === "") continue;
    parts.push(`${path}(${typeof reason === "string" && reason !== "" ? reason : "violation"})`);
  }
  return parts.join(", ");
}

async function checkProtectionStatus(): Promise<void> {
  try {
    const raw = await protectionStatus();
    if (typeof raw !== "string") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // status.json 损坏：fail-closed，按只读保护态处理并提示（契约 §2.4）。
      pendingProtectionToast = tStatic("protection.readonlyToastPlain");
      return;
    }
    if (parsed !== null && typeof parsed === "object") {
      const obj = parsed as { readonly?: unknown; violations?: unknown };
      if (obj.readonly === true) {
        const detail = formatProtectionViolations(obj.violations);
        pendingProtectionToast =
          detail !== ""
            ? tStatic("protection.readonlyToast", { detail })
            : tStatic("protection.readonlyToastPlain");
      }
    }
  } catch (err) {
    logDiag(`protection status check failed: ${String(err)}`);
  }
}

/** loading→false 首帧后运行基准测试并写报告（契约 §5.3）；任何失败只记诊断。 */
function startBaselineOnce(): void {
  if (baselineStarted) return;
  baselineStarted = true;
  void runBaseline()
    .then(async (report) => {
      let path: string | null = null;
      try {
        path = await writeBaselineReport(report);
      } catch (err) {
        logDiag(`baseline report write failed: ${String(err)}`);
      }
      showToast(
        report.ok ? "success" : "error",
        tStatic(report.ok ? "baseline.toast.ok" : "baseline.toast.fail", { path: path ?? "-" })
      );
    })
    .catch((err: unknown) => {
      logDiag(`baseline failed: ${String(err)}`);
    });
}

export default function App() {
  const t = useT();
  const [loading, setLoading] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const navigate = useNavStore((s) => s.navigate);
  const standalone = useNavStore((s) => s.params.standalone === "1");
  const playId = useNavStore((s) => s.params.play ?? "");
  const theme = useThemeStore((s) => s.theme);
  const cfg = useAppConfigStore();

  // Apply stored config on mount
  useEffect(() => {
    // 启动埋点：App 首次 useEffect 时刻（同名只记第一次）。
    markPerf("react_mount");
    applyFontSize(cfg.fontSize);
  }, [cfg.fontSize]);

  // Apply theme class to document
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else if (theme === "light") {
      root.classList.remove("dark");
    } else {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const apply = () => {
        if (mq.matches) root.classList.add("dark");
        else root.classList.remove("dark");
      };
      apply();
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
    // 显式返回：noImplicitReturns 要求所有分支同形。
    // 亮/暗两分支本就没有监听器要摘，等价于「无清理函数」。
    return undefined;
  }, [theme]);

  // Bootstrap data + parallel load for speed
  useEffect(() => {
    markPerf("bootstrap_start");
    // 第一批（首屏必需，await 完成后才取消 loading）。
    Promise.all([
      measurePerf("settings", () => useSettingsStore.getState().load()),
      measurePerf("conversation", () => useConversationStore.getState().load()),
      measurePerf("character", () => useCharacterStore.getState().load()),
      // 插件启用状态必须随启动恢复,否则 /translate、/search、/summarize 等
      // 斜杠命令与 code-reviewer 的 beforeSend 要等用户打开设置页才生效。
      // load() 是同步函数:包一层 Promise.resolve().then 后,即使插件 hook 同步
      // 抛错也会变成 rejection 交给下方统一 catch,不会卡住整个启动。
      measurePerf("plugin", () => Promise.resolve().then(() => usePluginStore.getState().load())),
      // App Plugin 运行时冷启动：builtin 只置 active（不 import 组件，不拖慢首屏），
      // user 插件才动态 import；必须在首屏渲染前把启用/状态恢复好，侧栏/快捷键/PanelHost
      // 才能按启用表过滤。失败由 store 内部写报告并吞掉，不阻断其它店。
      measurePerf("plugins", () => usePluginRuntimeStore.getState().loadEnabledAtStartup()),
      // 双模式状态（契约 §1.3）：失败静默保持 normal，不阻塞启动。
      measurePerf("app_mode", () => useAppModeStore.getState().load()),
      // 报告配置（契约 §5.3）：失败静默回退默认；必须在基准测试写报告前完成。
      measurePerf("report_config", () => loadReportsConfig()),
      // 保护状态（契约 §2.4）：只读保护态时提示违反项；失败静默。
      measurePerf("protection", () => checkProtectionStatus()),
      // 分类壳（docs/category-shell-contract.md §2）：读 localStorage 的 top/overrides
      // 并与当前 nav.panel 同步；同步函数，失败不阻塞启动。
      measurePerf("category_shell", () => {
        useCategoryShellStore.getState().init();
      }),
      // 翻译配置：10 个 dbGetSetting 并行仅 ~13–21ms，且 TranslateManager /
      // TranslationWorkspace 直接读它渲染（无 loaded 加载态）；放回第一批，
      // 避免面板先按默认值渲染、延迟 load 再覆盖用户刚改的设置（P2-5）。
      measurePerf("translate", () => useTranslateStore.getState().load()),
    ])
      .catch((e: unknown) => {
        // 单店 load() 内部大多自吞异常；这里兜住意外 rejection，避免启动时
        // 只留下一个 unhandled rejection、用户却以为「数据就是空的」。
        logDiag(`bootstrap load failed: ${String(e)}`);
        showToast("error", tStatic("app.partialLoadFailed"));
      })
      .finally(() => {
        markPerf("bootstrap_end");
        setLoading(false);
      });
    // 第二批（空闲时）：非首屏急需的 store + 预加载 markdown 渲染栈
    // （react-markdown + highlight ~600KB）+ 启动自动检查更新（不 await）。
    // 每项失败互不影响；第二批不阻塞 loading。
    // 降级定时从 300ms 压到 50ms、idle timeout 为 200ms：缩小「面板已读/已改、
    // 第二批尚未加载」的竞态窗口（P2-5）。
    type IdleCb = (cb: () => void, opts?: { timeout?: number }) => number;
    const idle: IdleCb =
      (window as unknown as { requestIdleCallback?: IdleCb }).requestIdleCallback ??
      (((cb: () => void) => setTimeout(cb, 50)) as unknown as IdleCb);
    idle(
      () => {
        // 第二批一律走 ensureLoaded()：store 已 loaded 则 no-op，不会用 DB 旧值
        // 覆盖面板在加载前已做的修改（P2-5）。
        const deferredStores: Array<[string, () => Promise<unknown>]> = [
          ["skill", () => useSkillStore.getState().ensureLoaded()],
          ["knowledge", () => useKnowledgeStore.getState().ensureLoaded()],
          ["adapter", () => useAdapterStore.getState().ensureLoaded()],
          ["memory", () => useMemoryStore.getState().ensureLoaded()],
          ["llama", () => useLlamaStore.getState().ensureLoaded()],
        ];
        for (const [name, load] of deferredStores) {
          measurePerf(name, load).catch((err: unknown) => {
            logDiag(`deferred store ${name} load failed: ${String(err)}`);
          });
        }
        import("./components/chat/MessageRenderer").catch(() => {
          // 有意静默：空闲预加载失败不影响任何功能——真正渲染时会再 import 一次，
          // 那次失败有 ErrorBoundary 与错误横幅接着。写日志反而会淹没 chat_errors.log。
        });
        void maybeAutoCheckUpdate();
      },
      { timeout: 200 }
    );
  }, []);

  // 启动埋点：loading 翻 false（首屏 AppShell 已渲染）后的第一帧上报一次。
  // rAF 可能不存在（jsdom 单测未 polyfill），此时降级为同步上报，绝不抛错。
  useEffect(() => {
    if (loading) return undefined;
    const finish = () => {
      markPerf("shell_first_frame");
      flushPerf();
      // 只读保护态提示（契约 §2.4）：此时 <ToastContainer /> 已挂载，toast 不会丢。
      if (pendingProtectionToast !== null) {
        const message = pendingProtectionToast;
        pendingProtectionToast = null;
        showToast("error", message);
      }
      // 基准测试（契约 §5.3）：与 perf 上报同处，首帧后跑一次
      startBaselineOnce();
    };
    const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => number })
      .requestAnimationFrame;
    if (typeof raf !== "function") {
      finish();
      return undefined;
    }
    const id = raf.call(globalThis, finish);
    return () => {
      const caf = (globalThis as { cancelAnimationFrame?: (id: number) => void })
        .cancelAnimationFrame;
      if (typeof caf === "function") caf.call(globalThis, id);
    };
  }, [loading]);

  // Global keyboard shortcuts (exact modifier matching)
  const shortcuts = useMemo(() => {
    const settings = () => useSettingsStore.getState();
    const conv = () => useConversationStore.getState();
    return [
      // Ctrl+1..7 / Ctrl+, —— 面板切换。清单来自 router/routes 的冻结表，
      // 不在这里手写第二份（顺序/键位一漂移，快捷键和侧栏就对不上）。
      ...buildPanelShortcuts(navigate, t),
      {
        key: "n",
        ctrl: true,
        description: t("palette.newChat"),
        handler: () => {
          // 任意面板下都先建会话再切回对话；create() 内部已设置 activeId/tabIds。
          // 接住 IPC 失败：快捷键没有 UI 反馈位，至少别留下 unhandled rejection。
          void conv()
            .create()
            .catch((e: unknown) => {
              logDiag(`new conversation failed: ${String(e)}`);
            });
          navigate("chat");
        },
      },
      {
        key: "k",
        ctrl: true,
        description: t("palette.placeholder"),
        handler: (e: KeyboardEvent) => {
          e.preventDefault();
          setPaletteOpen((v) => !v);
        },
      },
      {
        key: "w",
        ctrl: true,
        description: t("shortcut.closeTab"),
        handler: () => {
          const c = conv();
          if (c.activeId) c.closeTab(c.activeId);
        },
      },
      {
        key: "Tab",
        ctrl: true,
        description: t("shortcut.nextTab"),
        handler: () => {
          const c = conv();
          if (c.tabIds.length < 2) return;
          const i = c.tabIds.indexOf(c.activeId || "");
          const next = c.tabIds[(i + 1) % c.tabIds.length];
          if (next) c.openTab(next);
        },
      },
      {
        key: "Tab",
        ctrl: true,
        shift: true,
        description: t("shortcut.prevTab"),
        handler: () => {
          const c = conv();
          if (c.tabIds.length < 2) return;
          const i = c.tabIds.indexOf(c.activeId || "");
          const next = c.tabIds[(i - 1 + c.tabIds.length) % c.tabIds.length];
          if (next) c.openTab(next);
        },
      },
      {
        key: "Escape",
        description: t("chat.stop"),
        handler: () => {
          if (useChatStore.getState().isStreaming) useChatStore.getState().cancelGeneration();
        },
      },
      // 模型快速切换：Alt+↑/↓ 循环服务商，Alt+←/→ 循环子模型
      {
        key: "ArrowDown",
        alt: true,
        description: t("shortcut.nextProvider"),
        handler: () => {
          const s = settings();
          const i = s.models.findIndex((m) => m.name === s.activeModel);
          const next = s.models[(i + 1) % s.models.length];
          if (next) s.setActiveModel(next.name);
        },
      },
      {
        key: "ArrowUp",
        alt: true,
        description: t("shortcut.prevProvider"),
        handler: () => {
          const s = settings();
          const i = s.models.findIndex((m) => m.name === s.activeModel);
          const next = s.models[(i - 1 + s.models.length) % s.models.length];
          if (next) s.setActiveModel(next.name);
        },
      },
      {
        key: "ArrowLeft",
        alt: true,
        description: t("shortcut.prevSubModel"),
        handler: () => {
          const s = settings();
          const m = s.models.find((x) => x.name === s.activeModel);
          if (!m) return;
          // 与 Header 一致:缓存优先,回退预设;空列表不空转
          const list = getCachedModels(s.activeModel) || getSubModels(m.provider || "");
          if (list.length === 0) return;
          const idx = list.indexOf(m.model);
          const prev = list[(idx - 1 + list.length) % list.length];
          if (prev) {
            s.updateModel(m.name, { model: prev });
            s.persistModel(m.name);
          }
        },
      },
      {
        key: "ArrowRight",
        alt: true,
        description: t("shortcut.nextSubModel"),
        handler: () => {
          const s = settings();
          const m = s.models.find((x) => x.name === s.activeModel);
          if (!m) return;
          // 与 Header 一致:缓存优先,回退预设;空列表不空转
          const list = getCachedModels(s.activeModel) || getSubModels(m.provider || "");
          if (list.length === 0) return;
          const idx = list.indexOf(m.model);
          const next = list[(idx + 1) % list.length];
          if (next) {
            s.updateModel(m.name, { model: next });
            s.persistModel(m.name);
          }
        },
      },
    ];
  }, [t, navigate]);

  useKeyboardShortcuts(shortcuts);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-background">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">{t("app.loading")}</p>
        </div>
      </div>
    );
  }

  // 独立游戏窗口：不渲染 AppShell/Sidebar/Topbar，只渲染 StandaloneGameView（保留 Toast）。
  if (standalone) {
    return (
      <ErrorBoundary>
        <div className="flex h-screen flex-col bg-canvas text-ink">
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                {t("app.loading")}
              </div>
            }
          >
            <StandaloneGameView gameId={playId} />
          </Suspense>
          <ToastContainer />
        </div>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div className="flex h-screen flex-col bg-canvas text-ink">
        <AppShell onOpenSearch={() => setPaletteOpen(true)} />
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          // 设置不再是弹窗：命令面板的「打开设置」也走同一套导航。
          onOpenSettings={() => navigate("settings")}
        />
        {/* MCP 运行时授权：后端对未配置权限的工具发 mcp-permission-request */}
        <McpPermissionDialog />
        <ToastContainer />
        <ConfirmDialogHost />
      </div>
    </ErrorBoundary>
  );
}
