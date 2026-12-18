// @vitest-environment jsdom
//
// T-133 迁移：酒馆的 rp ↔ simulate 子模式不再由存储里的 tavernSubMode 驱动，
// 而是两个独立面板。面板身份由导航决定，二者互不串内容：
//   · simulate 面板只显示推演工作区与推演配置抽屉；
//   · roleplay 面板只显示酒馆视图。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/tavern/TavernView", () => ({
  TavernView: () => <div data-testid="tavern-view">tavern-view</div>,
}));
vi.mock("@/components/simulation/SimulationView", () => ({
  SimulationView: () => <div data-testid="simulation-view">simulation-view</div>,
}));

import { RoleplayPanel } from "./RoleplayPanel";
import { SimulatePanel } from "./SimulatePanel";

afterEach(cleanup);

describe("T-133 角色扮演 / 推演是两个独立面板", () => {
  it("simulate 面板显示推演工作区，配置收进抽屉，且不出现酒馆内容", () => {
    render(<SimulatePanel />);
    expect(screen.getByTestId("simulation-view")).toBeTruthy();
    expect(screen.queryByTestId("tavern-view")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "推演配置" }));
    expect(screen.getByText("推演玩法说明")).toBeTruthy();
  });

  it("roleplay 面板显示酒馆视图，且不出现推演内容", () => {
    render(<RoleplayPanel />);
    expect(screen.getByTestId("tavern-view")).toBeTruthy();
    expect(screen.queryByTestId("simulation-view")).toBeNull();
  });
});
