// @vitest-environment jsdom
//
// 设置 → 报告页（契约 §4.2）：
//   · 挂载时读取报告配置与 app_data 根路径，填充表单并预览绝对路径；
//   · 非法报告地址 / 保留数内联报错不保存；合法保存调 saveReportsConfig（5 键）+ toast；
//   · 插件模式改动记录列表与回滚流程（askConfirm → rollbackPluginChange 门面(带 path) → 刷新 + toast）；
//   · 改动记录解析失败/调用失败显示空态。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  dbGetSetting: vi.fn<(key: string) => Promise<string>>(),
  dbSaveSetting: vi.fn<(key: string, value: string) => Promise<void>>(),
  getAppDir: vi.fn<() => Promise<string>>(),
  pluginListChanges: vi.fn<() => Promise<string>>(),
  rollbackPluginChange: vi.fn<(id: string, path?: string) => Promise<void>>(),
  showToast: vi.fn(),
  askConfirm: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve("")) }));
vi.mock("@/lib/ipc/db", () => ({
  dbGetSetting: mocks.dbGetSetting,
  dbSaveSetting: mocks.dbSaveSetting,
}));
vi.mock("@/lib/ipc/fs", () => ({ getAppDir: mocks.getAppDir }));
vi.mock("@/lib/ipc/plugin-mode", () => ({
  pluginListChanges: mocks.pluginListChanges,
}));
// 回滚必须走 @/lib/plugin-mode 门面（门面负责写 plugin-mode-changes 报告）
vi.mock("@/lib/plugin-mode", () => ({
  rollbackPluginChange: mocks.rollbackPluginChange,
}));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/components/ui/ConfirmDialog", () => ({ askConfirm: mocks.askConfirm }));

import { ReportsPage } from "./ReportsPage";
import { loadReportsConfig } from "@/lib/reports";

const DEFAULT_LOADED: Record<string, string> = {
  report_dir: "cfg-reports",
  "report_keep_plugin-hot-start": "20",
  "report_keep_plugin-load-error": "20",
  report_keep_baseline: "1",
  "report_keep_plugin-mode-changes": "20",
};

function mockConfig(over: Record<string, string> = {}): void {
  const cfg = { ...DEFAULT_LOADED, ...over };
  mocks.dbGetSetting.mockImplementation(async (key: string) => cfg[key] ?? "");
}

const DIR_LABEL = "报告目录（相对应用数据目录）";
const EMPTY_DESC = "在插件模式下修改应用或插件后，改动记录会出现在这里，可一键回滚。";

function dirInput(): HTMLInputElement {
  return screen.getByLabelText(DIR_LABEL) as HTMLInputElement;
}

function keepInput(label: string): HTMLInputElement {
  return screen.getByLabelText(label) as HTMLInputElement;
}

async function waitLoaded(dir = "cfg-reports"): Promise<void> {
  await screen.findByDisplayValue(dir);
  await waitFor(() => {
    expect(screen.getByTestId("reports-dir-preview").textContent).toContain("/app/data");
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.dbGetSetting.mockResolvedValue("");
  mocks.dbSaveSetting.mockResolvedValue(undefined);
  mocks.getAppDir.mockResolvedValue("/app/data");
  mocks.pluginListChanges.mockResolvedValue("[]");
  mocks.rollbackPluginChange.mockResolvedValue(undefined);
  mocks.askConfirm.mockResolvedValue(true);
  mockConfig();
  // 重置 reports 模块级配置缓存
  await loadReportsConfig();
});

afterEach(cleanup);

describe("ReportsPage — 加载与填充", () => {
  it("挂载时读取配置并填充报告地址、4 类保留数与绝对路径预览", async () => {
    mockConfig({
      report_dir: "my-reports",
      "report_keep_plugin-hot-start": "7",
      "report_keep_plugin-load-error": "8",
      report_keep_baseline: "2",
      "report_keep_plugin-mode-changes": "9",
    });
    render(<ReportsPage />);

    await screen.findByDisplayValue("my-reports");
    expect(keepInput("插件热启动").value).toBe("7");
    expect(keepInput("基准测试").value).toBe("2");
    expect(keepInput("插件加载错误").value).toBe("8");
    expect(keepInput("插件模式改动记录").value).toBe("9");
    await waitFor(() => {
      expect(screen.getByTestId("reports-dir-preview").textContent).toBe(
        "实际路径：/app/data/my-reports"
      );
    });
    expect(mocks.dbGetSetting).toHaveBeenCalledWith("report_dir");
    expect(mocks.dbGetSetting).toHaveBeenCalledWith("report_keep_baseline");
  });

  it("空/缺失设置回退默认：reports 与各类默认保留数", async () => {
    mockConfig({
      report_dir: "",
      "report_keep_plugin-hot-start": "",
      "report_keep_plugin-load-error": "",
      report_keep_baseline: "",
      "report_keep_plugin-mode-changes": "",
    });
    render(<ReportsPage />);

    await waitLoaded("reports");
    expect(keepInput("插件热启动").value).toBe("20");
    expect(keepInput("基准测试").value).toBe("1");
    expect(keepInput("插件加载错误").value).toBe("20");
    expect(keepInput("插件模式改动记录").value).toBe("20");
    expect(screen.getByTestId("reports-dir-preview").textContent).toBe(
      "实际路径：/app/data/reports"
    );
  });

  it("输入报告地址时预览实时更新", async () => {
    render(<ReportsPage />);
    await waitLoaded();

    fireEvent.change(dirInput(), { target: { value: "logs/reports" } });
    expect(screen.getByTestId("reports-dir-preview").textContent).toBe(
      "实际路径：/app/data/logs/reports"
    );
  });
});

describe("ReportsPage — 校验与保存", () => {
  it("非法报告地址内联报错且不保存（../、绝对路径、盘符、空）", async () => {
    render(<ReportsPage />);
    await waitLoaded();

    for (const bad of ["../evil", "/abs/path", "C:\\reports", "  "]) {
      fireEvent.change(dirInput(), { target: { value: bad } });
      fireEvent.click(screen.getByTestId("reports-save"));
      expect(
        screen.getByText(
          "报告地址无效：必须是应用数据目录内的相对子路径（不能为空、不能是绝对路径或含盘符，也不能包含 ..）。"
        )
      ).toBeTruthy();
      expect(screen.queryByTestId("reports-dir-preview")).toBeNull();
    }
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("保留数越界（0 / 201）内联报错且不保存", async () => {
    render(<ReportsPage />);
    await waitLoaded();

    fireEvent.change(keepInput("基准测试"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("reports-save"));
    expect(screen.getByText("请输入 1 到 200 之间的整数。")).toBeTruthy();
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();

    fireEvent.change(keepInput("基准测试"), { target: { value: "201" } });
    fireEvent.click(screen.getByTestId("reports-save"));
    expect(screen.getByText("请输入 1 到 200 之间的整数。")).toBeTruthy();
    expect(mocks.dbSaveSetting).not.toHaveBeenCalled();
  });

  it("合法保存：整体调 saveReportsConfig（写 5 键）并弹成功 toast", async () => {
    render(<ReportsPage />);
    await waitLoaded();

    fireEvent.change(dirInput(), { target: { value: "  custom/dir  " } });
    fireEvent.change(keepInput("插件热启动"), { target: { value: "5" } });
    fireEvent.change(keepInput("基准测试"), { target: { value: "2" } });
    fireEvent.change(keepInput("插件加载错误"), { target: { value: "10" } });
    fireEvent.change(keepInput("插件模式改动记录"), { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("reports-save"));

    await waitFor(() => expect(mocks.dbSaveSetting).toHaveBeenCalledTimes(5));
    expect(mocks.dbSaveSetting).toHaveBeenCalledWith("report_dir", "custom/dir");
    expect(mocks.dbSaveSetting).toHaveBeenCalledWith("report_keep_plugin-hot-start", "5");
    expect(mocks.dbSaveSetting).toHaveBeenCalledWith("report_keep_baseline", "2");
    expect(mocks.dbSaveSetting).toHaveBeenCalledWith("report_keep_plugin-load-error", "10");
    expect(mocks.dbSaveSetting).toHaveBeenCalledWith("report_keep_plugin-mode-changes", "30");
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith("success", "报告设置已保存"));
    // 预览随新目录更新
    await waitFor(() =>
      expect(screen.getByTestId("reports-dir-preview").textContent).toBe(
        "实际路径：/app/data/custom/dir"
      )
    );
  });

  it("保存失败弹错误 toast", async () => {
    mocks.dbSaveSetting.mockRejectedValue(new Error("db down"));
    render(<ReportsPage />);
    await waitLoaded();

    fireEvent.click(screen.getByTestId("reports-save"));
    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "保存报告设置失败，请重试。")
    );
  });
});

describe("ReportsPage — 插件模式改动记录", () => {
  const active = {
    id: "c1",
    time: 1767000000000,
    path: "src/plugins/demo/index.ts",
    action: "write",
    rolled_back_at: null,
  };
  const rolled = {
    id: "c2",
    time: 1767000001000,
    path: "src/plugins/demo/b.ts",
    action: "direct",
    rolled_back_at: 1767000002000,
  };

  it("列出记录：显示时间/路径/操作/回滚状态，仅未回滚的带回滚按钮", async () => {
    mocks.pluginListChanges.mockResolvedValue(JSON.stringify([active, rolled]));
    render(<ReportsPage />);
    await waitLoaded();

    await waitFor(() => expect(screen.getAllByTestId("report-change-row")).toHaveLength(2));
    const rows = screen.getAllByTestId("report-change-row");
    const row1 = rows.find((r) => r.getAttribute("data-change-id") === "c1");
    const row2 = rows.find((r) => r.getAttribute("data-change-id") === "c2");
    if (!row1 || !row2) throw new Error("rows missing");

    expect(row1.getAttribute("data-rolled-back")).toBe("false");
    expect(within(row1).getByText("src/plugins/demo/index.ts")).toBeTruthy();
    expect(within(row1).getByTestId("report-change-action").textContent).toBe("写入");
    expect(within(row1).getByText("生效中")).toBeTruthy();
    expect(within(row1).getByRole("button", { name: "回滚" })).toBeTruthy();
    // 时间格式与 time 对应
    expect(within(row1).getByTestId("report-change-time").textContent).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
    );

    expect(row2.getAttribute("data-rolled-back")).toBe("true");
    expect(within(row2).getByText("src/plugins/demo/b.ts")).toBeTruthy();
    expect(within(row2).getByTestId("report-change-action").textContent).toBe("直接写入");
    expect(within(row2).getByText("已回滚")).toBeTruthy();
    expect(within(row2).queryByRole("button", { name: "回滚" })).toBeNull();
  });

  it("回滚流程：askConfirm → rollbackPluginChange(id, path) 门面 → 刷新列表 + 成功 toast（仅一次）", async () => {
    const afterRollback = { ...active, rolled_back_at: 1767000009000 };
    mocks.pluginListChanges
      .mockResolvedValueOnce(JSON.stringify([active]))
      .mockResolvedValueOnce(JSON.stringify([afterRollback]));
    render(<ReportsPage />);
    await waitLoaded();

    const row = await waitFor(() => {
      const el = document.querySelector('[data-change-id="c1"]');
      if (!el) throw new Error("row missing");
      return el as HTMLElement;
    });
    fireEvent.click(within(row).getByRole("button", { name: "回滚" }));

    await waitFor(() =>
      expect(mocks.rollbackPluginChange).toHaveBeenCalledWith("c1", "src/plugins/demo/index.ts")
    );
    expect(mocks.askConfirm).toHaveBeenCalledTimes(1);
    expect(mocks.askConfirm.mock.calls[0]?.[0]).toContain("c1");
    expect(mocks.askConfirm.mock.calls[0]?.[0]).toContain("src/plugins/demo/index.ts");
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith("success", "已回滚改动 c1"));
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.pluginListChanges).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const updated = document.querySelector('[data-change-id="c1"]');
      expect(updated?.getAttribute("data-rolled-back")).toBe("true");
      expect(updated?.textContent).toContain("已回滚");
    });
  });

  it("取消确认时不调用 rollbackPluginChange 门面", async () => {
    mocks.askConfirm.mockResolvedValue(false);
    mocks.pluginListChanges.mockResolvedValue(JSON.stringify([active]));
    render(<ReportsPage />);
    await waitLoaded();

    const row = await waitFor(() => {
      const el = document.querySelector('[data-change-id="c1"]');
      if (!el) throw new Error("row missing");
      return el as HTMLElement;
    });
    fireEvent.click(within(row).getByRole("button", { name: "回滚" }));

    await waitFor(() => expect(mocks.askConfirm).toHaveBeenCalledTimes(1));
    expect(mocks.rollbackPluginChange).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("回滚失败（门面抛错）弹一次错误 toast", async () => {
    mocks.pluginListChanges.mockResolvedValue(JSON.stringify([active]));
    mocks.rollbackPluginChange.mockRejectedValue(new Error("rollback failed"));
    render(<ReportsPage />);
    await waitLoaded();

    const row = await waitFor(() => {
      const el = document.querySelector('[data-change-id="c1"]');
      if (!el) throw new Error("row missing");
      return el as HTMLElement;
    });
    fireEvent.click(within(row).getByRole("button", { name: "回滚" }));

    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("error", "回滚失败，请重试。")
    );
    expect(mocks.showToast).toHaveBeenCalledTimes(1);
    // 失败不刷新列表
    expect(mocks.pluginListChanges).toHaveBeenCalledTimes(1);
  });

  it("解析失败显示空态", async () => {
    mocks.pluginListChanges.mockResolvedValue("not-json");
    render(<ReportsPage />);
    await waitLoaded();

    await waitFor(() => expect(screen.getByText("暂无插件模式改动记录")).toBeTruthy());
    expect(screen.getByText(EMPTY_DESC)).toBeTruthy();
    expect(screen.queryAllByTestId("report-change-row")).toHaveLength(0);
  });

  it("pluginListChanges 调用失败显示空态", async () => {
    mocks.pluginListChanges.mockRejectedValue(new Error("ipc fail"));
    render(<ReportsPage />);
    await waitLoaded();

    await waitFor(() => expect(screen.getByText("暂无插件模式改动记录")).toBeTruthy());
    expect(screen.queryAllByTestId("report-change-row")).toHaveLength(0);
  });

  it("非数组 / 缺少 id 的条目被忽略", async () => {
    mocks.pluginListChanges.mockResolvedValue(JSON.stringify([{ time: 1 }, { id: 123 }, active]));
    render(<ReportsPage />);
    await waitLoaded();

    await waitFor(() => expect(screen.getAllByTestId("report-change-row")).toHaveLength(1));
  });
});
