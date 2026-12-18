// @vitest-environment jsdom
//
// AppShell 根节点契约：基准测试 shell_render 依赖 [data-testid="app-shell"]。

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("@/router/PanelHost", () => ({ PanelHost: () => <div data-testid="panel-host" /> }));
vi.mock("./Sidebar", () => ({ Sidebar: () => null }));
vi.mock("./StatusBar", () => ({ StatusBar: () => null }));
vi.mock("./Topbar", () => ({ Topbar: () => null }));

import { AppShell } from "./AppShell";

afterEach(cleanup);

describe("AppShell", () => {
  it("根节点带 data-testid=app-shell（基准测试 shell_render 的定位点）", () => {
    const { container } = render(<AppShell onOpenSearch={vi.fn()} />);
    const root = container.querySelector('[data-testid="app-shell"]');
    expect(root).not.toBeNull();
    expect(root?.tagName).toBe("DIV");
  });
});
