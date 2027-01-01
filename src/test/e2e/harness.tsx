// src/test/e2e/harness.tsx — 全应用 e2e 冒烟公共夹具（W9-I）。
// 提供：真实内置面板注册表（27 面板 + 真实 PANEL_LOADERS 懒加载）、mockKernel（开箱默认应答表 empty/seeded）、
// mockHost、AppServicesProvider 包裹渲染（单面板经 PanelHost / 整壳 ShellLayout）、壳级单例复位、console.error 捕获。
// 仅测试使用（`src/test/e2e/**`）。

import { act, render, type RenderResult } from "@testing-library/react";
import { AppServicesProvider } from "@/app/services";
import { navigateHash } from "@/app/router/hashRouter";
import { resetLocaleForTests } from "@/lib/i18n";
import { clearPanelLazyCacheForTests, PanelHost } from "@/panels/host";
import { createPanelRegistry, registerBuiltinPanels } from "@/panels/registry";
import { ShellLayout } from "@/shell/ShellLayout";
import { resetBuiltinPaletteProvidersForTests } from "@/shell/paletteBuiltin";
import { clearReferenceSourcesForTests } from "@/shell/paletteReferences";
import { resetShellStoreForTests } from "@/shell/state/shellStore";
import { resetNowPlayingControllerForTests } from "@/shell/nowplaying";
import { bindUiNavigate } from "@/shell/ui-services";
import { createMockHost, type MockHost, type MockHostOptions } from "@/test/mockHost";
import {
  createMockKernel,
  createMockServices,
  type MockKernel,
  type MockKernelHandler,
  type MockKernelOptions,
  type MockServices,
  type MockStreamSpec,
} from "@/test/mockKernel";
import type { DefaultsMode } from "./rpcDefaults";
import type { JsonValue } from "@/kernel/types";
import type { ReactElement } from "react";

export interface E2EServicesOptions {
  /** 默认应答表模式：empty（空态）/ seeded（有数据态）。缺省 empty。 */
  mode?: DefaultsMode;
  /** 追加/覆盖 rpc handler（优先级高于默认表）。 */
  rpc?: Record<string, MockKernelHandler | JsonValue>;
  /** 追加/覆盖流。 */
  streams?: Record<string, MockStreamSpec>;
  hostOptions?: MockHostOptions;
  /** 拿到 mockHost 后做额外注入（如改写某个方法）。 */
  hostSetup?: (host: MockHost) => void;
  /** 拿到 mockKernel 后做额外注入。 */
  kernelSetup?: (kernel: MockKernel) => void;
  /** 追加 kernel 选项（useDefaults 由 mode 决定，不被覆盖）。 */
  kernelOptions?: Omit<MockKernelOptions, "useDefaults" | "rpc" | "streams">;
}

export interface E2EContext extends MockServices {
  mode: DefaultsMode;
}

/** 创建一套 e2e 服务：真实 27 面板注册表（真实 loader）+ mock kernel（默认表）+ mock host。 */
export function createE2EServices(options: E2EServicesOptions = {}): E2EContext {
  const mode = options.mode ?? "empty";
  const kernel = createMockKernel({
    ...options.kernelOptions,
    useDefaults: mode,
    ...(options.rpc === undefined ? {} : { rpc: options.rpc }),
    ...(options.streams === undefined ? {} : { streams: options.streams }),
  });
  const host = createMockHost(options.hostOptions ?? {});
  options.hostSetup?.(host);
  options.kernelSetup?.(kernel);
  const registry = createPanelRegistry();
  registerBuiltinPanels(registry);
  const services = createMockServices({ kernel, host, registry });
  return { ...services, mode };
}

/** 壳级单例复位（每个用例前调用；配合 beforeEach）。 */
export function resetShellSingletons(): void {
  clearPanelLazyCacheForTests();
  resetShellStoreForTests();
  resetLocaleForTests();
  resetBuiltinPaletteProvidersForTests();
  clearReferenceSourcesForTests();
  resetNowPlayingControllerForTests();
  window.location.hash = "";
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset["space"];
  delete document.documentElement.dataset["accent"];
  bindUiNavigate(navigateHash);
}

/** 经 PanelHost 渲染单个真实面板（走真实懒加载 + 错误边界 + 能力收窄）。 */
export function renderPanel(
  ctx: E2EContext,
  panelId: string,
  params: string | URLSearchParams = ""
): RenderResult {
  const search = typeof params === "string" ? new URLSearchParams(params) : params;
  return render(
    <AppServicesProvider services={ctx.services}>
      <PanelHost
        panelId={panelId}
        params={search}
        navigate={ctx.services.navigate}
        registry={ctx.registry}
        kernel={ctx.kernel.client}
        host={ctx.host.host}
        i18n={ctx.services.i18n}
      />
    </AppServicesProvider>
  );
}

/** 渲染整壳（Topbar/Sidebar/PanelHost/CommandPalette/NowPlayingBar/StatusBar…）。 */
export function renderShell(ctx: E2EContext): RenderResult {
  return render(
    <AppServicesProvider services={ctx.services}>
      <ShellLayout />
    </AppServicesProvider>
  );
}

export function renderNode(ctx: E2EContext, node: ReactElement): RenderResult {
  return render(<AppServicesProvider services={ctx.services}>{node}</AppServicesProvider>);
}

/**
 * 捕获 console.error（返回数组与还原函数）。e2e 断言「渲染/交互全程无 console.error」。
 * 注意：React 的 act 警告、未捕获渲染错误、jsdom not-implemented 提示都会进 console.error。
 */
export function captureConsoleError(): { messages: string[]; restore: () => void } {
  const messages: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]): void => {
    messages.push(
      args
        .map((a) =>
          a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : String(a)
        )
        .join(" ")
    );
  };
  return {
    messages,
    restore: () => {
      console.error = original;
    },
  };
}

/** jsdom 的 HTMLMediaElement.play/pause 未实现（调用会 console.error）：替换为派发事件的空实现。 */
export function stubMediaElements(): void {
  const proto = HTMLMediaElement.prototype as unknown as Record<string, unknown>;
  proto["play"] = function play(this: HTMLMediaElement): Promise<void> {
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  };
  proto["pause"] = function pause(this: HTMLMediaElement): void {
    this.dispatchEvent(new Event("pause"));
  };
  proto["load"] = function load(): void {
    /* noop */
  };
}

/** 等待微任务 + 宏任务队列排空（异步加载面板/数据）；包在 act 里避免 React 泄露「未包裹 act」告警。 */
export async function flushAsync(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}
