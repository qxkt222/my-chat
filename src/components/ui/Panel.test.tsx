// @vitest-environment jsdom
//
// Panel 的组件测试：标题、副标题、动作、主体都要渲染。

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Panel } from "./Panel";

afterEach(cleanup);

describe("Panel", () => {
  it("渲染面板头与主体", () => {
    render(
      <Panel title="对话" subtitle="12 条消息" actions={<button type="button">新建</button>}>
        面板主体
      </Panel>
    );

    expect(screen.getByTestId("ui-panel")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "对话" })).toBeTruthy();
    expect(screen.getByText("12 条消息")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建" })).toBeTruthy();
    expect(screen.getByText("面板主体")).toBeTruthy();
  });
});
