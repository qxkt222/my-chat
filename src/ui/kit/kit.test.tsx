// @vitest-environment jsdom
// src/ui/kit/kit.test.tsx — W7-A 补齐的 L2 业务组件：JsonTree / DiffViewer / AttachmentChip / ToolCallCard /
// ApprovalCard / QuestionCard / VirtualList / Markdown 安全策略 / ActivityRow 状态与进度 / Toast 关闭。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { resetLocaleForTests } from "@/lib/i18n";
import { resetShellStoreForTests, useShellStore } from "@/shell/state/shellStore";
import {
  ActivityRow,
  ApprovalCard,
  AttachmentChip,
  computeVirtualWindow,
  DiffViewer,
  formatBytes,
  JsonTree,
  Markdown,
  QuestionCard,
  safeMarkdownImageUrl,
  safeMarkdownUrl,
  ToastHost,
  ToolCallCard,
  VirtualList,
} from "./index";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetShellStoreForTests();
  resetLocaleForTests();
});

describe("JsonTree", () => {
  it("按 defaultExpandDepth 展开/折叠；叶子按类型着色类；点击 toggle 折叠根", () => {
    const { container } = render(
      <JsonTree
        data={{ a: 1, b: "x", c: true, d: null, e: [1, 2], f: { g: "h" } }}
        defaultExpandDepth={1}
      />
    );
    expect(screen.getByTestId("json-tree")).toBeTruthy();
    const tree = screen.getByTestId("json-tree");
    expect(tree.textContent).toContain('"a"');
    expect(tree.textContent).toContain("1");
    expect(tree.textContent).toContain('"x"');
    expect(tree.textContent).toContain("true");
    expect(tree.textContent).toContain("null");
    // depth 1 的子对象默认折叠：显示 Object{n}/Array(n) 摘要
    expect(tree.textContent).toContain("Array(2)");
    expect(tree.textContent).toContain("Object{1}");
    expect(tree.textContent).not.toContain('"g"');
    expect(container.querySelectorAll("[data-kind='string']").length).toBeGreaterThan(0);

    // 展开 e 数组（找到包含 Array(2) 的那个 toggle）
    const toggles = screen.getAllByTestId("json-toggle");
    const arrToggle = toggles.find((b) => b.parentElement?.textContent?.includes("Array(2)"));
    if (arrToggle === undefined) throw new Error("array toggle not found");
    fireEvent.click(arrToggle);
    expect(screen.getByTestId("json-tree").textContent).toContain("2");
    // 折叠根（第一个 toggle）
    const rootToggle = screen.getAllByTestId("json-toggle")[0];
    if (rootToggle === undefined) throw new Error("root toggle not found");
    fireEvent.click(rootToggle);
    expect(screen.queryByTestId("json-children")).toBeNull();
    expect(screen.getByTestId("json-tree").textContent).toContain("Object{6}");
  });

  it("叶子根值（非对象）直接显示；中文/undefined 不崩", () => {
    render(<JsonTree data="你好" />);
    expect(screen.getByTestId("json-tree").textContent).toContain('"你好"');
    cleanup();
    render(<JsonTree data={undefined} />);
    expect(screen.getByTestId("json-tree").textContent).toContain("undefined");
    cleanup();
    render(<JsonTree data={{}} defaultExpandDepth={3} />);
    expect(screen.getByTestId("json-tree").textContent).toContain("—");
  });

  it("copyable：点击复制 JSON 到剪贴板并切换文案", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<JsonTree data={{ a: 1 }} name="payload" copyable />);
    const btn = screen.getByTestId("json-copy");
    expect(btn.textContent).toBe("复制 JSON");
    fireEvent.click(btn);
    expect(writeText).toHaveBeenCalledWith('{\n  "a": 1\n}');
    await screen.findByText("已复制");
    expect(screen.getByTestId("json-copy").textContent).toBe("已复制");
  });
});

describe("DiffViewer", () => {
  it("before/after → 行级 diff；统计 +N -M；行 data-type 区分新增/删除/上下文", () => {
    render(
      <DiffViewer
        filename="a.ts"
        before={"const a = 1;\nconst b = 2;"}
        after={"const a = 1;\nconst b = 3;\nconst c = 4;"}
      />
    );
    const root = screen.getByTestId("diff-viewer");
    expect(root.getAttribute("data-added")).toBe("2");
    expect(root.getAttribute("data-removed")).toBe("1");
    expect(root.textContent).toContain("a.ts");
    expect(root.textContent).toContain("+2");
    expect(root.textContent).toContain("-1");
    const lines = screen.getAllByTestId("diff-line");
    expect(lines.map((l) => l.getAttribute("data-type"))).toEqual(["same", "remove", "add", "add"]);
    expect(lines[1]?.textContent).toContain("const b = 2;");
    expect(lines[2]?.textContent).toContain("const b = 3;");
  });

  it("patch 输入：统一 diff 补丁解析；无差异显示空态", () => {
    render(<DiffViewer patch={"@@ -1,2 +1,1 @@\n keep\n-gone\n"} />);
    expect(screen.getAllByTestId("diff-line").map((l) => l.getAttribute("data-type"))).toEqual([
      "same",
      "remove",
    ]);
    cleanup();
    render(<DiffViewer before={"same"} after={"same"} />);
    // 相同文本 → 一行 same，不显示空态
    expect(screen.getAllByTestId("diff-line").map((l) => l.getAttribute("data-type"))).toEqual([
      "same",
    ]);
    cleanup();
    render(<DiffViewer before="" after="" />);
    expect(screen.getByTestId("diff-empty").textContent).toBe("没有差异");
  });
});

describe("AttachmentChip", () => {
  it("formatBytes：B / KB / MB；非法 → 空串", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
    expect(formatBytes(-1)).toBe("");
    expect(formatBytes(Number.NaN)).toBe("");
  });

  it("ready 显示大小；uploading 显示进度与进度条；failed 显示失败；移除按钮回调", () => {
    const onRemove = vi.fn();
    render(<AttachmentChip name="report.pdf" size={2048} onRemove={onRemove} />);
    const chip = screen.getByTestId("attachment-chip");
    expect(chip.getAttribute("data-status")).toBe("ready");
    expect(screen.getByTestId("attachment-size").textContent).toBe("2.0 KB");
    expect(chip.textContent).toContain("report.pdf");
    fireEvent.click(screen.getByTestId("attachment-remove"));
    expect(onRemove).toHaveBeenCalledTimes(1);

    cleanup();
    render(<AttachmentChip name="a.png" kind="image" status="uploading" progress={42} />);
    expect(screen.getByTestId("attachment-status").textContent).toContain("上传中");
    expect(screen.getByTestId("attachment-status").textContent).toContain("42%");
    expect(screen.queryByTestId("attachment-remove")).toBeNull();

    cleanup();
    render(<AttachmentChip name="b.png" status="failed" />);
    expect(screen.getByTestId("attachment-chip").getAttribute("data-status")).toBe("failed");
    expect(screen.getByTestId("attachment-status").textContent).toBe("上传失败");
  });
});

describe("ToolCallCard", () => {
  it("running 默认展开：状态文案/参数 JSON/结果；点击折叠后隐藏主体", () => {
    const { container } = render(
      <ToolCallCard
        name="read_file"
        title="README.md"
        status="running"
        args={{ path: "README.md", lines: 10 }}
        durationMs={120}
      />
    );
    const card = screen.getByTestId("tool-call-card");
    expect(card.getAttribute("data-status")).toBe("running");
    expect(screen.getByTestId("tool-status").textContent).toBe("运行中");
    expect(screen.getByTestId("tool-duration").textContent).toBe("120 ms");
    expect(screen.getByTestId("tool-args").textContent).toContain("README.md");
    expect(card.textContent).toContain("read_file");
    expect(container.querySelector("[data-status='running']")).toBeTruthy();

    fireEvent.click(screen.getByTestId("tool-toggle"));
    expect(screen.queryByTestId("tool-args")).toBeNull();
    expect(screen.getByTestId("tool-toggle").textContent).toBe("展开");
  });

  it("success 默认折叠；展开显示字符串结果；error 显示错误文本；无主体不显示折叠按钮", () => {
    render(<ToolCallCard name="shell" status="success" result={"ok\nline2"} durationMs={1500} />);
    expect(screen.queryByTestId("tool-result")).toBeNull();
    fireEvent.click(screen.getByTestId("tool-toggle"));
    expect(screen.getByTestId("tool-result").textContent).toBe("ok\nline2");
    expect(screen.getByTestId("tool-duration").textContent).toBe("1.5 s");
    expect(screen.getByTestId("tool-status").textContent).toBe("成功");

    cleanup();
    render(<ToolCallCard name="shell" status="error" error="permission denied" defaultOpen />);
    expect(screen.getByTestId("tool-error").textContent).toBe("permission denied");
    expect(screen.getByTestId("tool-call-card").getAttribute("data-status")).toBe("error");

    cleanup();
    render(<ToolCallCard name="noop" status="pending" />);
    expect(screen.queryByTestId("tool-toggle")).toBeNull();
    expect(screen.getByTestId("tool-status").textContent).toBe("等待中");
  });

  it("denied 状态文案", () => {
    render(<ToolCallCard name="shell" status="denied" />);
    expect(screen.getByTestId("tool-status").textContent).toBe("已拒绝");
  });
});

describe("ApprovalCard", () => {
  const request = {
    id: "ap-1",
    tool: "shell",
    title: "rm -rf build",
    risk: "high" as const,
    reason: "删除工作区目录",
    args: { command: "rm -rf build" },
  };

  it("pending：显示工具/风险/原因/参数与三个按钮；回调被触发", () => {
    const onApprove = vi.fn();
    const onDeny = vi.fn();
    const onAlwaysAllow = vi.fn();
    render(
      <ApprovalCard
        request={request}
        onApprove={onApprove}
        onDeny={onDeny}
        onAlwaysAllow={onAlwaysAllow}
      />
    );
    const card = screen.getByTestId("approval-card");
    expect(card.getAttribute("data-risk")).toBe("high");
    expect(card.getAttribute("data-decision")).toBe("pending");
    expect(screen.getByTestId("approval-tool").textContent).toBe("shell");
    expect(screen.getByTestId("approval-reason").textContent).toContain("删除工作区目录");
    expect(screen.getByTestId("approval-args").textContent).toContain("rm -rf build");
    expect(card.textContent).toContain("高");
    fireEvent.click(screen.getByTestId("approval-approve"));
    fireEvent.click(screen.getByTestId("approval-deny"));
    fireEvent.click(screen.getByTestId("approval-always"));
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDeny).toHaveBeenCalledTimes(1);
    expect(onAlwaysAllow).toHaveBeenCalledTimes(1);
  });

  it("已决（approved/denied）不再显示按钮，显示结果文案；busy 时按钮禁用；无 onAlwaysAllow 不显示始终允许", () => {
    render(<ApprovalCard request={{ tool: "web_fetch", risk: "low" }} decision="approved" />);
    expect(screen.getByTestId("approval-decision").textContent).toBe("已允许");
    expect(screen.queryByTestId("approval-approve")).toBeNull();
    expect(screen.queryByTestId("approval-always")).toBeNull();
    expect(screen.getByTestId("approval-card").textContent).toContain("低");

    cleanup();
    render(<ApprovalCard request={{ tool: "x" }} decision="denied" />);
    expect(screen.getByTestId("approval-decision").textContent).toBe("已拒绝");

    cleanup();
    render(<ApprovalCard request={{ tool: "x" }} busy onApprove={vi.fn()} onDeny={vi.fn()} />);
    expect((screen.getByTestId("approval-approve") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("approval-deny") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("approval-card").textContent).toContain("等待审批");
  });
});

describe("QuestionCard", () => {
  it("单选：未选提交报错；选择后提交回调含 selected；必答校验不再报错", () => {
    const onSubmit = vi.fn();
    render(
      <QuestionCard
        question={{
          id: "q1",
          header: "部署",
          question: "选择目标环境",
          options: [
            { value: "dev", label: "开发", description: "本地" },
            { value: "prod", label: "生产" },
          ],
        }}
        onSubmit={onSubmit}
      />
    );
    fireEvent.click(screen.getByTestId("question-submit"));
    expect(screen.getByTestId("question-error").textContent).toBe("请先选择或填写回答");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("question-option-prod"));
    expect(screen.getByTestId("question-option-prod").getAttribute("data-checked")).toBe("true");
    // 单选：选另一个会替换
    fireEvent.click(screen.getByTestId("question-option-dev"));
    expect(screen.getByTestId("question-option-prod").getAttribute("data-checked")).toBe("false");
    fireEvent.click(screen.getByTestId("question-option-prod"));
    fireEvent.click(screen.getByTestId("question-submit"));
    expect(onSubmit).toHaveBeenCalledWith({ questionId: "q1", selected: ["prod"] });
    expect(screen.queryByTestId("question-error")).toBeNull();
  });

  it("多选 + 自由填写：可同时选中多个并附带 freeText；提交后 answered 只读展示", () => {
    const onSubmit = vi.fn();
    const question = {
      id: "q2",
      question: "选择要启用的能力",
      multiple: true,
      allowFreeText: true,
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    };
    render(
      <QuestionCard
        question={question}
        answer={{ questionId: "q2", selected: ["a", "b"], freeText: "再加 C" }}
      />
    );
    expect(screen.getByTestId("question-answered").textContent).toBe("已回答");
    expect(screen.getByTestId("question-answer-freetext").textContent).toBe("再加 C");
    expect(screen.queryByTestId("question-submit")).toBeNull();
    expect(screen.queryByTestId("question-freetext")).toBeNull();
    expect(screen.getByTestId("question-option-a").getAttribute("data-checked")).toBe("true");
    expect(screen.getByTestId("question-option-b").getAttribute("data-checked")).toBe("true");

    cleanup();
    render(<QuestionCard question={question} onSubmit={onSubmit} onSkip={vi.fn()} />);
    fireEvent.click(screen.getByTestId("question-option-a"));
    fireEvent.click(screen.getByTestId("question-option-b"));
    fireEvent.click(screen.getByTestId("question-option-b")); // 再点取消
    fireEvent.change(screen.getByTestId("question-freetext"), { target: { value: "  再加 C  " } });
    fireEvent.click(screen.getByTestId("question-submit"));
    expect(onSubmit).toHaveBeenCalledWith({
      questionId: "q2",
      selected: ["a"],
      freeText: "再加 C",
    });
    expect(screen.getByTestId("question-skip")).toBeTruthy();
  });

  it("无选项 → 自由填写必填；onSkip 回调；disabled 禁用", () => {
    const onSubmit = vi.fn();
    const onSkip = vi.fn();
    render(
      <QuestionCard
        question={{ id: "q3", question: "你的名字？" }}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />
    );
    fireEvent.click(screen.getByTestId("question-submit"));
    expect(screen.getByTestId("question-error")).toBeTruthy();
    fireEvent.change(screen.getByTestId("question-freetext"), { target: { value: "小明" } });
    fireEvent.click(screen.getByTestId("question-submit"));
    expect(onSubmit).toHaveBeenCalledWith({ questionId: "q3", selected: [], freeText: "小明" });
    fireEvent.click(screen.getByTestId("question-skip"));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });
});

describe("VirtualList（固定行高窗口化）", () => {
  it("computeVirtualWindow：首屏/滚动/末尾/空列表的区间与占位高度", () => {
    expect(
      computeVirtualWindow({ count: 0, itemHeight: 48, scrollTop: 0, viewportHeight: 240 })
    ).toEqual({
      start: 0,
      end: 0,
      topSpacer: 0,
      bottomSpacer: 0,
    });
    // 视口 240 → 可见 5 行；overscan 2 → 0..7
    expect(
      computeVirtualWindow({
        count: 200,
        itemHeight: 48,
        scrollTop: 0,
        viewportHeight: 240,
        overscan: 2,
      })
    ).toEqual({ start: 0, end: 7, topSpacer: 0, bottomSpacer: (200 - 7) * 48 });
    // 滚动到第 100 行：100-2=98 .. 105+2=107
    expect(
      computeVirtualWindow({
        count: 200,
        itemHeight: 48,
        scrollTop: 4800,
        viewportHeight: 240,
        overscan: 2,
      })
    ).toEqual({ start: 98, end: 107, topSpacer: 98 * 48, bottomSpacer: (200 - 107) * 48 });
    // 滚动越界被夹到最后
    expect(
      computeVirtualWindow({
        count: 10,
        itemHeight: 48,
        scrollTop: 99999,
        viewportHeight: 240,
        overscan: 0,
      })
    ).toEqual({ start: 5, end: 10, topSpacer: 5 * 48, bottomSpacer: 0 });
    // 非法行高回退 48
    expect(
      computeVirtualWindow({
        count: 3,
        itemHeight: 0,
        scrollTop: 0,
        viewportHeight: 100,
        overscan: 0,
      })
    ).toEqual({ start: 0, end: 3, topSpacer: 0, bottomSpacer: 0 });
  });

  it("空列表渲染 empty 占位；200 项只渲染首屏窗口（含 overscan）而非全部；滚动后窗口随 scrollTop 移动", () => {
    render(
      <VirtualList
        items={[]}
        renderItem={(x: string) => <span>{x}</span>}
        empty={<span>空空如也</span>}
        height={200}
      />
    );
    expect(screen.getByTestId("virtual-list-empty").textContent).toBe("空空如也");
    cleanup();

    const items = Array.from({ length: 200 }, (_, i) => `第${i}项`);
    render(
      <VirtualList
        items={items}
        renderItem={(item, index) => <span data-testid={`vl-item-${index}`}>{item}</span>}
        height={240}
        estimateHeight={48}
        overscan={6}
      />
    );
    const list = screen.getByTestId("virtual-list");
    expect(list.getAttribute("data-count")).toBe("200");
    expect(list.getAttribute("role")).toBe("list");
    // 视口 240 / 行高 48 = 5 行 + 下缓冲 6 行 = 11 行（不是全部 200 行）
    expect(within(list).queryAllByTestId(/^vl-item-/).length).toBe(11);
    expect(screen.getByTestId("vl-item-0").textContent).toBe("第0项");
    expect(screen.getByTestId("virtual-row-0").getAttribute("aria-posinset")).toBe("1");
    expect(screen.getByTestId("virtual-row-0").getAttribute("aria-setsize")).toBe("200");
    expect(screen.queryByTestId("virtual-spacer-top")).toBeNull();
    expect(screen.getByTestId("virtual-spacer-bottom").style.height).toBe(`${(200 - 11) * 48}px`);

    // 滚动到第 100 行附近：窗口移动到 94..111，首行消失、顶部出现占位
    fireEvent.scroll(list, { target: { scrollTop: 4800 } });
    expect(list.getAttribute("data-visible-start")).toBe("94");
    expect(list.getAttribute("data-visible-end")).toBe("111");
    expect(screen.queryByTestId("vl-item-0")).toBeNull();
    expect(screen.getByTestId("vl-item-94").textContent).toBe("第94项");
    expect(screen.getByTestId("virtual-spacer-top").style.height).toBe(`${94 * 48}px`);
    expect(within(list).queryAllByTestId(/^vl-item-/).length).toBe(17);

    // 滚到底：最后一项可见，底部占位消失
    fireEvent.scroll(list, { target: { scrollTop: 200 * 48 } });
    expect(screen.getByTestId("vl-item-199").textContent).toBe("第199项");
    expect(screen.queryByTestId("virtual-spacer-bottom")).toBeNull();
  });
});

describe("Markdown 安全策略", () => {
  it("safeMarkdownUrl / safeMarkdownImageUrl 白名单", () => {
    expect(safeMarkdownUrl("https://example.com")).toBe("https://example.com");
    expect(safeMarkdownUrl("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeMarkdownUrl("#sec")).toBe("#sec");
    expect(safeMarkdownUrl("/notes/1")).toBe("/notes/1");
    expect(safeMarkdownUrl("mcmedia://generated/a.png")).toBe("mcmedia://generated/a.png");
    expect(safeMarkdownUrl("javascript:alert(1)")).toBe("");
    expect(safeMarkdownUrl("vbscript:msgbox(1)")).toBe("");
    expect(safeMarkdownUrl("file:///C:/x")).toBe("");
    expect(safeMarkdownUrl("  https://ok.example  ")).toBe("https://ok.example");

    expect(safeMarkdownImageUrl("https://x/y.png")).toBe("https://x/y.png");
    expect(safeMarkdownImageUrl("data:image/png;base64,AAA")).toBe("data:image/png;base64,AAA");
    expect(safeMarkdownImageUrl("data:text/html,<script>")).toBe("");
    expect(safeMarkdownImageUrl("javascript:alert(1)")).toBe("");
  });

  it("外链带 target=_blank + rel=noopener noreferrer；javascript: 链接降级为无 href 文本；非法图片降级为 alt 文本", () => {
    const md = [
      "[外部](https://example.com/a) [坏链](javascript:alert(1)) [邮件](mailto:a@b.c)",
      "",
      "![好图](https://x/y.png)",
      "",
      "![坏图](javascript:alert(1))",
      "",
      "<script>alert(1)</script>",
    ].join("\n");
    const { container } = render(<Markdown>{md}</Markdown>);
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/a");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(links[1]?.getAttribute("href")).toBe("mailto:a@b.c");
    expect(links[1]?.getAttribute("target")).toBe("_blank");
    // 坏链没有 href
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(container.textContent).toContain("坏链");

    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.getAttribute("src")).toBe("https://x/y.png");
    expect(imgs[0]?.getAttribute("loading")).toBe("lazy");
    expect(container.querySelector('img[src^="javascript"]')).toBeNull();
    expect(container.textContent).toContain("坏图");
    // 原始 HTML 不执行也不成为 DOM：<script> 被转义为纯文本显示（不启用 rehype-raw）
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });

  it("onLinkClick 返回 true 时阻止默认跳转（宿主 opener 接管）", () => {
    const opened: string[] = [];
    render(
      <Markdown
        onLinkClick={(href) => {
          opened.push(href);
          return true;
        }}
      >
        {"[doc](https://example.com/doc)"}
      </Markdown>
    );
    const link = screen.getByText("doc");
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(opened).toEqual(["https://example.com/doc"]);
  });
});

describe("ActivityRow / ToastHost", () => {
  it("ActivityRow：状态点 data-status、进度条 aria 值与宽度", () => {
    render(<ActivityRow label="导入" detail="12/30" status="running" progress={40} />);
    const row = screen.getByTestId("activity-row");
    expect(row.getAttribute("data-status")).toBe("running");
    expect(row.textContent).toContain("导入");
    expect(screen.getByTestId("activity-progress").getAttribute("aria-valuenow")).toBe("40");
    cleanup();
    render(<ActivityRow label="空闲" active />);
    expect(screen.getByTestId("activity-row").getAttribute("data-status")).toBe("running");
    expect(screen.queryByTestId("activity-progress")).toBeNull();
    cleanup();
    render(<ActivityRow label="失败" status="error" />);
    expect(screen.getByTestId("activity-row").getAttribute("data-status")).toBe("error");
  });

  it("ToastHost：按 kind 上 role；点击关闭按钮从 store 移除", () => {
    useShellStore.getState().pushToast("error", "出错了", { ttlMs: 0 });
    useShellStore.getState().pushToast("info", "提示", { ttlMs: 0 });
    render(<ToastHost />);
    const items = screen.getAllByTestId("toast-item");
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("role")).toBe("alert");
    expect(items[1]?.getAttribute("role")).toBe("status");
    const firstDismiss = screen.getAllByTestId("toast-dismiss")[0];
    if (firstDismiss === undefined) throw new Error("no toast dismiss");
    fireEvent.click(firstDismiss);
    expect(screen.getAllByTestId("toast-item")).toHaveLength(1);
    expect(useShellStore.getState().toasts[0]?.message).toBe("提示");
  });
});
