// shell/ShellLayout.tsx — 主窗口壳布局（03 §1.2）：
//   Topbar / Sidebar / PanelHost(主内容) / Inspector / NowPlayingBar / StatusBar + 浮层（CommandPalette/ToastHost/ConfirmDialog）。
// 路由：唯一 hashchange 订阅点 → resolveCurrentRoute；跨空间深链自动把当前空间切到目标面板的 space。
// W7-A：
//   · 内核未就绪时显示降级横幅（连接态/重试），pill 同步显示「重连中…」；面板照常渲染（依赖内核的面板用 kit KernelGate 占位）；
//   · 深链 `#/games?play=<id>&standalone=1` / `#/video?mini=<id>` → host.window.openSecondary 开次级窗口，主窗口回根路由；
//   · 路由变化时同步 activePanelId、记最近访问、关闭命令面板；文档属性（主题/气质/强调色）随壳态同步。

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { navigateHash, subscribeHash, type RouteLocation } from "@/app/router/hashRouter";
import { useAppServices, useKernelInfo } from "@/app/services";
import { useT } from "@/lib/i18n";
import { PanelHost } from "@/panels/host";
import { ConfirmDialog, ToastHost } from "@/ui/kit";
import { CommandPalette } from "./CommandPalette";
import { ensureBuiltinPaletteProviders } from "./paletteBuiltin";
import { Inspector } from "./Inspector";
import { NowPlayingBar } from "./NowPlayingBar";
import { resolveCurrentRoute } from "./route";
import { detectSecondaryLaunch } from "./SecondaryWindowHost";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { Topbar } from "./Topbar";
import { useGlobalKeymap } from "./useGlobalKeymap";
import { useShellDocumentSync } from "./useShellDocumentSync";
import { useShellStore } from "./state/shellStore";
import { uiServices } from "./ui-services";
import css from "./shell.module.css";

export interface ShellLayoutProps {
  /** 测试注入初始路由（缺省读 window.location.hash 并经注册表解析/回退）。 */
  initialRoute?: RouteLocation;
}

function syncShellWithRoute(next: RouteLocation): void {
  const store = useShellStore.getState();
  // 跨空间深链：进入别的空间的面板时自动切空间。
  if (next.space !== undefined && next.space !== store.space) store.setSpace(next.space);
  store.setActivePanel(next.panelId);
  store.pushRecent(next.panelId);
  if (store.paletteOpen) store.closePalette();
}

/** 内核降级横幅：内核非 ready 时出现（启动中/重连中/未能启动）；failed 时提供重试。 */
function KernelBanner(): ReactNode {
  const t = useT();
  const { runtime } = useAppServices();
  const info = useKernelInfo(runtime);
  if (info.state === "ready") return null;
  return (
    <div
      className={css.kernelBanner}
      data-testid="kernel-banner"
      data-state={info.state}
      role="status"
    >
      <span className={css.kernelBannerText}>
        {info.state === "failed"
          ? t("kernel.banner.failed")
          : info.state === "restarting"
            ? t("kernel.banner.restarting")
            : t("kernel.banner.starting")}
      </span>
      {info.state === "failed" && (
        <button
          type="button"
          className={css.chipPrimary}
          data-testid="kernel-banner-retry"
          onClick={() => {
            void runtime.restart("ui-retry").catch(() => undefined);
          }}
        >
          {t("kernel.retry")}
        </button>
      )}
    </div>
  );
}

export function ShellLayout(props: ShellLayoutProps = {}): ReactNode {
  const services = useAppServices();
  const { registry, runtime, host, i18n, onErrorReport } = services;
  const [route, setRoute] = useState<RouteLocation>(
    () => props.initialRoute ?? resolveCurrentRoute(registry)
  );
  const launchedRef = useRef<string | null>(null);
  const spaceTone = useShellStore((s) => s.spaceTone);
  ensureBuiltinPaletteProviders(registry);

  useGlobalKeymap();
  useShellDocumentSync();

  useEffect(() => {
    const off = subscribeHash((raw) => {
      const next = resolveCurrentRoute(registry, raw);
      setRoute(next);
      syncShellWithRoute(next);
    });
    const initial = props.initialRoute ?? resolveCurrentRoute(registry);
    syncShellWithRoute(initial);
    return off;
    // 仅在挂载 / 注册表变更时重挂 hashchange 监听；初始路由只取挂载时值。
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 见上
  }, [registry]);

  // 次级窗口深链（FC-13）：开窗 + 主窗口回根路由（同一次深链只处理一次）。
  useEffect(() => {
    const launch = detectSecondaryLaunch(route);
    if (launch === null) return;
    if (launchedRef.current === route.raw) return;
    launchedRef.current = route.raw;
    void Promise.resolve()
      .then(() =>
        host.window.openSecondary({
          label: launch.label,
          hash: launch.hash,
          width: launch.width,
          height: launch.height,
          title: launch.title,
        })
      )
      .catch(() => {
        uiServices.toast("error", i18n.t("shells.secondary.openFailed"));
      });
    navigateHash(launch.redirectHash, { replace: true });
  }, [route, host, i18n]);

  const panelNavigate = useCallback((hash: string, opts?: { replace?: boolean }) => {
    navigateHash(hash, opts ?? {});
  }, []);

  const params = useMemo(() => new URLSearchParams(route.params), [route]);

  return (
    <div className={css.root} data-testid="shell-root" data-space-tone={spaceTone ? "on" : "off"}>
      <Topbar routePanelId={route.panelId} />
      <KernelBanner />
      <div className={css.body}>
        <Sidebar routePanelId={route.panelId} />
        <main className={css.main}>
          <div className={css.content}>
            <PanelHost
              panelId={route.panelId}
              params={params}
              navigate={panelNavigate}
              registry={registry}
              kernel={runtime.client}
              host={host}
              i18n={i18n}
              {...(onErrorReport === undefined ? {} : { onErrorReport })}
            />
          </div>
        </main>
        <Inspector />
      </div>
      <NowPlayingBar />
      <StatusBar />
      <CommandPalette />
      <ToastHost />
      <ConfirmDialog />
    </div>
  );
}
