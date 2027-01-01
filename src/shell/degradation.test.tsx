// @vitest-environment jsdom
// src/shell/degradation.test.tsx — 降级（03 §3.4 / 04-waves §6）：
//   内核未就绪时 pill「重连中」/降级横幅、依赖内核面板 KernelGate 占位不崩、内核恢复自动放行、
//   KernelPill 诊断浮层（状态/版本/generation/延迟/错误/重试/重启）。全程 mock kernel。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppServicesProvider } from "@/app/services";
import { navigateHash } from "@/app/router/hashRouter";
import { resetLocaleForTests } from "@/lib/i18n";
import { clearPanelLazyCacheForTests } from "@/panels/host";
import type { PanelDefV3, PanelProps } from "@/panels/types";
import {
  createMockKernel,
  createMockServices,
  type MockKernel,
  type MockServices,
} from "@/test/mockKernel";
import { KernelGate } from "@/ui/kit";
import { ShellLayout } from "./ShellLayout";
import { resetBuiltinPaletteProvidersForTests } from "./paletteBuiltin";
import { clearReferenceSourcesForTests } from "./paletteReferences";
import { resetShellStoreForTests } from "./state/shellStore";
import { bindUiNavigate } from "./ui-services";

function renderShell(mock: MockServices): void {
  render(
    <AppServicesProvider services={mock.services}>
      <ShellLayout />
    </AppServicesProvider>
  );
}

function kernelMock(options: Parameters<typeof createMockKernel>[0] = {}): MockKernel {
  return createMockKernel(options);
}

beforeEach(() => {
  clearPanelLazyCacheForTests();
  resetShellStoreForTests();
  resetLocaleForTests();
  resetBuiltinPaletteProvidersForTests();
  clearReferenceSourcesForTests();
  window.location.hash = "";
  bindUiNavigate(navigateHash);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("内核降级：pill 状态 / 降级横幅 / 面板不崩", () => {
  it("starting：pill 显示「内核启动中…」、横幅可见、面板照常渲染不崩；rpc 抛 kernel/starting", async () => {
    const kernel = kernelMock({ info: { state: "starting", kernelVersion: "" } });
    const mock = createMockServices({ kernel });
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    const pill = screen.getByTestId("kernel-pill");
    expect(pill.getAttribute("data-state")).toBe("starting");
    expect(pill.textContent).toContain("内核启动中");
    const banner = screen.getByTestId("kernel-banner");
    expect(banner.getAttribute("data-state")).toBe("starting");
    expect(banner.textContent).toContain("内核启动中");
    expect(screen.queryByTestId("kernel-banner-retry")).toBeNull();
    expect(screen.getByTestId("status-kernel").getAttribute("data-tone")).toBe("warning");

    await expect(kernel.client.rpc("session", "list", {})).rejects.toMatchObject({
      code: "kernel/starting",
    });
  });

  it("restarting（sidecar 被杀后重连中）：pill 文案「重连中…」、横幅 restarting、rpc kernel/starting", async () => {
    const kernel = kernelMock();
    const mock = createMockServices({ kernel });
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      kernel.setState("restarting");
    });
    const pill = screen.getByTestId("kernel-pill");
    expect(pill.getAttribute("data-state")).toBe("restarting");
    expect(pill.textContent).toContain("重连中");
    expect(screen.getByTestId("kernel-banner").getAttribute("data-state")).toBe("restarting");
    expect(screen.getByTestId("kernel-banner").textContent).toContain("内核重连中");
    expect(screen.getByTestId("status-kernel").textContent).toContain("重连中");
    await expect(kernel.client.rpc("notes", "list", {})).rejects.toMatchObject({
      code: "kernel/starting",
    });
    // 恢复 ready 后横幅消失、pill 就绪
    act(() => {
      kernel.setState("ready", { generation: 2 });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("kernel-banner")).toBeNull();
    });
    expect(screen.getByTestId("kernel-pill").getAttribute("data-state")).toBe("ready");
    // 就绪后状态栏回到版本号 + 默认 tone（不再显示连接态文案）
    expect(screen.getByTestId("status-kernel").getAttribute("data-state")).toBe("ready");
    expect(screen.getByTestId("status-kernel").getAttribute("data-tone")).toBe("default");
    expect(screen.getByTestId("status-kernel").textContent).toContain("0.4.0-rc.2");
  });

  it("failed：pill「内核未能启动」+ 横幅重试；点重试调 runtime.restart 并转「重连中…」；rpc kernel/not-ready", async () => {
    const kernel = kernelMock();
    const mock = createMockServices({ kernel });
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      kernel.setState("failed", { error: "sidecar exited with code 1" });
    });
    expect(screen.getByTestId("kernel-pill").getAttribute("data-state")).toBe("failed");
    expect(screen.getByTestId("kernel-pill").textContent).toContain("内核未能启动");
    const banner = screen.getByTestId("kernel-banner");
    expect(banner.getAttribute("data-state")).toBe("failed");
    expect(banner.textContent).toContain("内核未能启动");
    await expect(kernel.client.rpc("session", "list", {})).rejects.toMatchObject({
      code: "kernel/not-ready",
    });

    fireEvent.click(screen.getByTestId("kernel-banner-retry"));
    await waitFor(() => {
      expect(kernel.restarts).toContain("ui-retry");
    });
    await waitFor(() => {
      expect(screen.getByTestId("kernel-pill").getAttribute("data-state")).toBe("restarting");
    });
    expect(screen.getByTestId("kernel-pill").textContent).toContain("重连中");
  });

  it("KernelGate：内核未就绪时显示占位（不渲染真实内容、不抛错）并可重试；ready 后自动放行；degraded 也放行", async () => {
    const kernel = kernelMock({ info: { state: "restarting" } });
    const mock = createMockServices({ kernel });
    function GatePanel(props: PanelProps) {
      return (
        <KernelGate>
          <div data-testid="kernel-ready-content">真实内容:{props.panelId}</div>
        </KernelGate>
      );
    }
    const def: PanelDefV3 = {
      schemaVersion: 3,
      id: "kgate",
      name: "Kernel Gate 测试面板",
      version: "0.6.0",
      space: "work",
      scope: { level: "top", top: "work" },
      group: "tools",
      order: 9000,
    };
    mock.registry.register(def, { default: GatePanel });
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      navigateHash("#/kgate");
    });
    await waitFor(() => {
      expect(screen.getByTestId("kernel-unavailable")).toBeTruthy();
    });
    expect(screen.queryByTestId("kernel-ready-content")).toBeNull();
    expect(screen.getByTestId("kernel-unavailable").getAttribute("data-state")).toBe("connecting");
    fireEvent.click(screen.getByTestId("kernel-unavailable-retry"));
    expect(kernel.restarts).toContain("ui-retry");

    act(() => {
      kernel.setState("ready", { generation: 2 });
    });
    await waitFor(() => {
      expect(screen.getByTestId("kernel-ready-content").textContent).toBe("真实内容:kgate");
    });
    expect(screen.queryByTestId("kernel-unavailable")).toBeNull();

    // degraded（延迟过高）仍视为可用
    act(() => {
      kernel.setLatency(2500);
    });
    expect(screen.getByTestId("kernel-ready-content")).toBeTruthy();
    expect(screen.getByTestId("status-kernel").textContent).toContain("降级");

    // 再次 down → 占位回来（data-state=down）
    act(() => {
      kernel.setState("failed", { error: "boom" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("kernel-unavailable").getAttribute("data-state")).toBe("down");
    });
    expect(screen.getByTestId("kernel-unavailable").textContent).toContain("内核未能启动");
  });

  it("KernelGate 无 AppServices 上下文时直接渲染 children（单测/故事不拦截）", () => {
    render(
      <KernelGate>
        <span data-testid="bare-child">bare</span>
      </KernelGate>
    );
    expect(screen.getByTestId("bare-child").textContent).toBe("bare");
  });
});

describe("KernelPill 诊断浮层", () => {
  it("ready：点击展开浮层显示状态/版本/代际/延迟；不泄露 baseUrl/token；重启按钮调 runtime.restart", async () => {
    const kernel = kernelMock({ latencyMs: 12 });
    const mock = createMockServices({ kernel });
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    const pill = screen.getByTestId("kernel-pill");
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(pill);
    const popover = screen.getByTestId("kernel-popover");
    expect(popover.textContent).toContain("内核诊断");
    expect(screen.getByTestId("kernel-popover-state").textContent).toBe("就绪");
    expect(screen.getByTestId("kernel-popover-version").textContent).toBe("0.4.0-rc.2");
    expect(screen.getByTestId("kernel-popover-generation").textContent).toBe("1");
    expect(screen.getByTestId("kernel-popover-latency").textContent).toBe("12 ms");
    expect(popover.textContent).not.toContain("127.0.0.1");
    expect(popover.textContent).not.toContain("/g/");
    expect(screen.queryByTestId("kernel-retry")).toBeNull();

    fireEvent.click(screen.getByTestId("kernel-restart"));
    await waitFor(() => {
      expect(kernel.restarts).toEqual(["ui-restart"]);
    });
    expect(screen.getByTestId("kernel-pill").getAttribute("data-state")).toBe("restarting");
    // 重连中：重启按钮禁用
    expect((screen.getByTestId("kernel-restart") as HTMLButtonElement).disabled).toBe(true);
  });

  it("failed：浮层显示错误并给出重试；点重试调 runtime.restart；Esc / 外部点击关闭浮层", async () => {
    const kernel = kernelMock();
    const mock = createMockServices({ kernel });
    renderShell(mock);
    await screen.findByTestId("panel-dashboard");
    act(() => {
      kernel.setState("failed", { error: "spawn ENOENT" });
    });
    fireEvent.click(screen.getByTestId("kernel-pill"));
    expect(screen.getByTestId("kernel-popover-error").textContent).toBe("spawn ENOENT");
    fireEvent.click(screen.getByTestId("kernel-retry"));
    await waitFor(() => {
      expect(kernel.restarts).toEqual(["ui-retry"]);
    });
    expect(screen.getByTestId("kernel-pill").getAttribute("data-state")).toBe("restarting");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("kernel-popover")).toBeNull();
    // 再次打开后点击外部关闭
    fireEvent.click(screen.getByTestId("kernel-pill"));
    expect(screen.getByTestId("kernel-popover")).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("kernel-popover")).toBeNull();
  });
});
