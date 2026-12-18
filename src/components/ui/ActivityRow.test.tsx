// @vitest-environment jsdom
//
// ActivityRow 的组件测试：名称/时间渲染，运行中状态点带读屏文字。

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ActivityRow } from "./ActivityRow";

afterEach(cleanup);

describe("ActivityRow", () => {
  it("渲染任务名与时间", () => {
    render(<ActivityRow status="success" name="翻译任务" time="12:30" />);

    expect(screen.getByText("翻译任务")).toBeTruthy();
    expect(screen.getByText("12:30")).toBeTruthy();
  });

  it("运行中的状态点有读屏标签", () => {
    render(<ActivityRow status="running" name="团队 run" />);

    expect(screen.getByRole("img", { name: "运行中" })).toBeTruthy();
  });
});
