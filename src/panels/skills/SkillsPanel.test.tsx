// @vitest-environment jsdom
// panels/skills/SkillsPanel.test.tsx — 技能面板组件测试（W8-F，mock kernel=createMockKernel / mock host=createMockHost）：
// 三态（加载/就绪/错误重试）、内核降级与恢复、搜索过滤、详情（元数据/工具白名单映射/旧字段适配/SKILL.md 预览/调用预览）、
// 新建与编辑（字段校验 + save wire 断言）、投影失败提示、对话模式开关（启用停用）、删除两步确认、重新生成投影、
// DSH 原生只读目录与不可用降级、SCHEMA_TOO_NEW 只读、投影不可用降级、英文回退。

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JsonObject, JsonValue } from "@/kernel/types";
import { createMockHost } from "@/test/mockHost";
import { createMockKernel, type MockKernel } from "@/test/mockKernel";
import type { PanelEventBus, PanelI18n, PanelProps } from "../types";
import SkillsPanel from "./index";
import { renderSkillMarkdown } from "./logic";
import type { SkillView } from "./types";

afterEach(() => cleanup());

const events: PanelEventBus = {
  on: () => () => undefined,
  off: () => undefined,
  emit: () => undefined,
};

// 宿主 i18n.t 原样返回 key → 走面板分片回退（等价于分片尚未在全局 i18n 注册时的行为）。
const passthroughI18n: PanelI18n = { locale: "zh-CN", t: (key) => key };
const englishI18n: PanelI18n = { locale: "en", t: (key) => key };

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SKILL_A: JsonObject = {
  id: "sk-1",
  name: "写作助手",
  slug: "writing-helper",
  description: "帮你润色段落",
  systemPrompt: "你是写作助手。",
  model: "deepseek-chat",
  temperature: 0.7,
  category: "写作",
  tags: ["写作", "润色"],
  tools: ["srv-1/t1", "plugin/echo/say [x]", "??"],
  memoryTags: ["偏好"],
  liteEnabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T03:04:05.000Z",
  dshSkillFile: "skills/writing-helper/SKILL.md",
};

const SKILL_B: JsonObject = {
  id: "sk-2",
  name: "摘要",
  slug: "summary",
  description: "把长文压缩成要点",
  systemPrompt: "你是摘要助手。",
  model: "",
  temperature: null,
  category: "",
  tags: [],
  tools: [],
  memoryTags: [],
  liteEnabled: false,
  createdAt: "2026-01-03T00:00:00.000Z",
  updatedAt: "2026-01-03T00:00:00.000Z",
  dshSkillFile: "skills/summary/SKILL.md",
};

const LEGACY_A: JsonObject = {
  id: "sk-1",
  name: "写作助手",
  system_prompt: "你是写作助手。",
  model: "gpt-x",
  temperature: 0.3,
  tools_json: '["srv-1/t1"]',
  memory_tags: '["偏好"]',
  lite_enabled: true,
  created_at: "2025-12-01T00:00:00.000Z",
};

const ALLOW_A: JsonObject = {
  skillId: "sk-1",
  tools: ["srv-1/t1", "plugin/echo/say [x]", "??"],
  allow: ["mcp__srv-1__t1", "plugin/echo/say"],
  mapped: [
    { ref: "srv-1/t1", kind: "mcp", tool: "mcp__srv-1__t1" },
    { ref: "plugin/echo/say [x]", kind: "plugin", tool: "plugin/echo/say" },
  ],
  unmapped: ["??"],
};

const PROJECTION_OK: JsonObject = {
  skillsRoot: "C:/dsh/skills",
  available: true,
  manifest: [],
  entries: [],
  lastError: null,
};

interface Overrides {
  skills?: JsonObject[];
  detail?: (id: string) => JsonObject | null;
  save?: (args: JsonObject) => JsonValue;
  allow?: JsonObject;
  projection?: JsonObject;
  sessions?: JsonObject;
  native?: (args: JsonObject) => JsonValue;
}

function setupKernel(overrides: Overrides = {}): MockKernel {
  const k = createMockKernel();
  // 内存版 skillStore：save 后 get 读回最新记录（与真内核一致——保存会真实落域）。
  const store = new Map<string, JsonObject>();
  if (overrides.skills !== undefined) {
    for (const item of overrides.skills) store.set(String(item["id"] ?? ""), item);
  } else {
    store.set("sk-1", { ...SKILL_A, legacy: LEGACY_A });
    store.set("sk-2", { ...SKILL_B, legacy: {} });
  }
  k.handle("skillStore", "list", () => ({ skills: [...store.values()], total: store.size }));
  k.handle("skillStore", "get", (args) => {
    const id = String(args["id"] ?? "");
    if (overrides.detail !== undefined) return { skill: overrides.detail(id) };
    return { skill: store.get(id) ?? null };
  });
  k.handle("skillStore", "toolAllowlist", (args) => {
    if (overrides.allow !== undefined) return overrides.allow;
    if (String(args["id"]) === "sk-1") return ALLOW_A;
    return { skillId: String(args["id"]), tools: [], allow: [], mapped: [], unmapped: [] };
  });
  k.handle("skillStore", "projectionStatus", () => overrides.projection ?? PROJECTION_OK);
  k.handle("skillStore", "save", (args) => {
    if (overrides.save !== undefined) return overrides.save(args);
    const s = (args["skill"] ?? {}) as JsonObject;
    const id = typeof s["id"] === "string" ? s["id"] : "sk-new";
    const name = String(s["name"] ?? "");
    const slug = id === "sk-1" ? "writing-helper" : name === "新技能" ? "new-skill" : "saved-skill";
    const skill: JsonObject = {
      ...s,
      id,
      slug,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-05T00:00:00.000Z",
      dshSkillFile: `skills/${slug}/SKILL.md`,
      legacy: id === "sk-1" ? LEGACY_A : {},
    };
    store.set(id, skill);
    return {
      skill,
      created: !("id" in s),
      projection: { ok: true, written: true, removedPrevious: false },
    };
  });
  k.handle("skillStore", "delete", () => ({ deleted: true, projectionRemoved: true }));
  k.handle("skillStore", "regenerate", () => ({
    written: 1,
    unchanged: 2,
    removed: ["old-skill"],
    total: 4,
  }));
  k.handle(
    "session",
    "list",
    () => overrides.sessions ?? { items: [{ sessionId: "s-1", blank: false }] }
  );
  k.handle("skills", "list", (args) => {
    if (overrides.native !== undefined) return overrides.native(args);
    return {
      skills: [
        {
          name: "w5c-catalog-skill",
          description: "discoverable through skills/list",
          modelInvocable: true,
        },
      ],
    };
  });
  return k;
}

interface RenderResult {
  nav: ReturnType<typeof vi.fn>;
}

function renderPanel(k: MockKernel, opts?: { i18n?: PanelI18n; params?: string }): RenderResult {
  const nav = vi.fn();
  const props: PanelProps = {
    panelId: "skills",
    params: new URLSearchParams(opts?.params ?? ""),
    navigate: nav,
    host: createMockHost().host,
    kernel: k.client,
    i18n: opts?.i18n ?? passthroughI18n,
    events,
  };
  render(<SkillsPanel {...props} />);
  return { nav };
}

function callsOf(k: MockKernel, ns: string, method: string): JsonObject[] {
  return k.calls.filter((c) => c.ns === ns && c.method === method).map((c) => c.args);
}

async function ready(k: MockKernel): Promise<void> {
  renderPanel(k);
  await screen.findByTestId("skills-list");
}

function setValue(testId: string, value: string): void {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

function click(testId: string): void {
  fireEvent.click(screen.getByTestId(testId));
}

describe("三态与内核降级", () => {
  it("先显示加载态；skillStore/list 就绪后渲染列表与计数", async () => {
    const k = createMockKernel();
    const list = deferred<JsonValue>();
    k.handle("skillStore", "list", () => list.promise);
    k.handle("skillStore", "projectionStatus", () => PROJECTION_OK);
    k.handle("session", "list", () => ({ items: [{ sessionId: "s-1" }] }));
    k.handle("skills", "list", () => ({ skills: [] }));
    renderPanel(k);
    expect(screen.getByTestId("skills-loading")).toBeTruthy();
    expect(screen.getByTestId("panel-skills").getAttribute("data-kernel-state")).toBe("ready");
    await act(async () => {
      list.resolve({ skills: [SKILL_A], total: 1 });
    });
    await screen.findByTestId("skills-list");
    expect(screen.getByTestId("skills-count").textContent).toBe("共 1 个技能");
    expect(screen.getByTestId("skill-row-sk-1").textContent).toContain("写作助手");
  });

  it("加载失败显示错误态（错误码 + 文案），点重试后恢复就绪", async () => {
    const k = setupKernel();
    k.failNext("skillStore", "list", "skillStore/store-unavailable", "mychat_skills 打不开");
    renderPanel(k);
    const box = await screen.findByTestId("skills-boot-error");
    expect(box.getAttribute("role")).toBe("alert");
    expect(within(box).getByTestId("skills-boot-error-code").textContent).toBe(
      "skillStore/store-unavailable"
    );
    expect(within(box).getByTestId("skills-boot-error-message").textContent).toBe(
      "技能存储暂不可用"
    );
    expect(screen.queryByTestId("skills-list")).toBeNull();

    click("skills-boot-retry");
    await screen.findByTestId("skills-list");
    expect(screen.getByTestId("skill-row-sk-1")).toBeTruthy();
  });

  it("SCHEMA_TOO_NEW 加载失败 → 只读横幅文案 + 错误码，不渲染写入口", async () => {
    const k = setupKernel();
    k.failNext("skillStore", "list", "SCHEMA_TOO_NEW", "schema version 9");
    renderPanel(k);
    const box = await screen.findByTestId("skills-boot-error");
    expect(box.textContent).toContain("数据由更新版本写入（SCHEMA_TOO_NEW），技能面板已切换为只读");
    expect(within(box).getByTestId("skills-boot-error-code").textContent).toBe("SCHEMA_TOO_NEW");
    expect(screen.queryByTestId("skills-new")).toBeNull();
  });

  it("内核未就绪 → 降级占位且不发 RPC；恢复 ready 自动加载；掉线再降级；degraded 仍可用", async () => {
    const k = setupKernel();
    k.setInfo({ state: "starting" });
    renderPanel(k);
    const degraded = screen.getByTestId("skills-degraded");
    expect(degraded.textContent).toContain("正在连接内核…");
    expect(k.calls).toHaveLength(0);
    expect(screen.queryByTestId("skills-list")).toBeNull();

    act(() => {
      k.setState("ready");
    });
    await screen.findByTestId("skills-list");

    act(() => {
      k.setState("failed");
    });
    expect(screen.getByTestId("skills-degraded").textContent).toContain("内核暂不可用");
    expect(screen.queryByTestId("skills-list")).toBeNull();

    act(() => {
      k.setState("ready");
    });
    await screen.findByTestId("skills-list");
    act(() => {
      k.setLatency(3000);
    });
    await waitFor(() => {
      expect(screen.getByTestId("skills-kernel-degraded").textContent).toContain("内核响应较慢");
    });
    expect(screen.getByTestId("skill-row-sk-1")).toBeTruthy();
  });

  it("投影不可用（skills-home-unavailable）→ 提示但技能库仍可读写（新建按钮可用）", async () => {
    const k = setupKernel({ projection: { ...PROJECTION_OK, available: false, skillsRoot: "" } });
    await ready(k);
    expect(screen.getByTestId("skills-projection-unavailable").textContent).toContain(
      "SKILL.md 投影不可用（未配置 DSH_HOME）"
    );
    expect((screen.getByTestId("skills-new") as HTMLButtonElement).disabled).toBe(false);
  });

  it("英文界面回退到 en 分片文案", async () => {
    const k = setupKernel();
    renderPanel(k, { i18n: englishI18n });
    await screen.findByTestId("skills-list");
    expect(screen.getByText("Skills")).toBeTruthy();
    expect(screen.getByTestId("skills-count").textContent).toBe("2 skills");
    expect(screen.getByTestId("skills-new").textContent).toContain("New skill");
  });
});

describe("列表 / 搜索 / 详情", () => {
  it("搜索按名称过滤；无匹配显示空态；清空恢复", async () => {
    const k = setupKernel();
    await ready(k);
    expect(screen.getByTestId("skill-row-sk-1")).toBeTruthy();
    expect(screen.getByTestId("skill-row-sk-2")).toBeTruthy();

    setValue("skills-search", "摘要");
    await waitFor(() => {
      expect(screen.queryByTestId("skill-row-sk-1")).toBeNull();
    });
    expect(screen.getByTestId("skill-row-sk-2")).toBeTruthy();
    expect(screen.getByTestId("skills-count").textContent).toBe("共 1 个技能");

    setValue("skills-search", "zzz-no-hit");
    await waitFor(() => {
      expect(screen.getByTestId("skills-empty").textContent).toContain("没有匹配的技能");
    });
    setValue("skills-search", "");
    await waitFor(() => {
      expect(screen.getByTestId("skills-count").textContent).toBe("共 2 个技能");
    });
  });

  it("空库显示空态与提示", async () => {
    const k = setupKernel({ skills: [] });
    await ready(k);
    expect(screen.getByTestId("skills-empty").textContent).toContain("还没有技能");
    expect(screen.getByTestId("skills-count").textContent).toBe("共 0 个技能");
    expect(screen.getByTestId("skills-select-hint").textContent).toContain("选择左侧技能查看详情");
  });

  it("选中技能 → get {id} + toolAllowlist {id}；展示元数据 / 工具白名单映射 / 旧字段 / SKILL.md 预览 / 调用预览", async () => {
    const k = setupKernel();
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-1")).getByRole("button", { name: /写作助手/ })
    );

    const detail = await screen.findByTestId("skill-detail");
    expect(detail.textContent).toContain("写作助手");
    expect(screen.getByTestId("skill-detail-description").textContent).toBe("帮你润色段落");
    expect(screen.getByTestId("skill-detail-prompt").textContent).toBe("你是写作助手。");
    expect(detail.textContent).toContain("writing-helper");
    expect(detail.textContent).toContain("deepseek-chat");
    expect(detail.textContent).toContain("0.7");

    await waitFor(() => {
      expect(screen.getAllByTestId("skill-allow-entry")).toHaveLength(2);
    });
    const entries = screen.getAllByTestId("skill-allow-entry");
    expect(entries[0]?.textContent).toContain("srv-1/t1");
    expect(entries[0]?.textContent).toContain("mcp__srv-1__t1");
    expect(entries[0]?.textContent).toContain("旧 MCP 引用");
    expect(entries[1]?.textContent).toContain("plugin/echo/say");
    expect(entries[1]?.textContent).toContain("插件工具");
    expect(screen.getByTestId("skill-allow-count").textContent).toBe("allow：2 个");
    expect(screen.getByTestId("skill-allow-unmapped").textContent).toContain("??");

    // 旧字段适配（legacy 原始记录）
    const legacy = screen.getByTestId("skill-legacy");
    expect(within(legacy).getByTestId("skill-legacy-model").textContent).toBe("gpt-x");
    expect(within(legacy).getByTestId("skill-legacy-temperature").textContent).toBe("0.3");
    expect(within(legacy).getByTestId("skill-legacy-tools_json").textContent).toBe('["srv-1/t1"]');
    expect(within(legacy).getByTestId("skill-legacy-memory_tags").textContent).toBe('["偏好"]');
    expect(within(legacy).getByTestId("skill-legacy-lite_enabled").textContent).toBe("true");

    // SKILL.md 预览 = 内核投影格式（由归一后的视图渲染）
    const expectedView: SkillView = {
      id: "sk-1",
      name: "写作助手",
      slug: "writing-helper",
      description: "帮你润色段落",
      systemPrompt: "你是写作助手。",
      model: "deepseek-chat",
      temperature: 0.7,
      category: "写作",
      tags: ["写作", "润色"],
      tools: ["srv-1/t1", "plugin/echo/say [x]", "??"],
      memoryTags: ["偏好"],
      liteEnabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T03:04:05.000Z",
      dshSkillFile: "skills/writing-helper/SKILL.md",
      legacy: LEGACY_A,
      toolsRaw: null,
      memoryTagsRaw: null,
      tagsRaw: null,
    };
    const mdPreview = screen.getByTestId("skill-md-preview").textContent ?? "";
    expect(mdPreview).toBe(renderSkillMarkdown(expectedView));
    expect(mdPreview).toContain("name: writing-helper");
    expect(mdPreview).toContain(
      '  mychat: {"legacyId":"sk-1","tags":["写作","润色"],"liteEnabled":true,'
    );
    expect(mdPreview.endsWith("---\n\n你是写作助手。\n")).toBe(true);

    // 调用预览
    const invoke = screen.getByTestId("skill-invoke-preview");
    expect(invoke.textContent).toContain("/writing-helper");
    expect(invoke.textContent).toContain("会话内通过 /writing-helper 调用");
    expect(screen.getByTestId("skill-invoke-lite").textContent).toBe("对话（lite）模式：可用");
    expect(invoke.textContent).toContain("允许工具：2 个");
    expect(invoke.textContent).toContain("记忆标签：偏好");
    expect(invoke.textContent).toContain("绑定模型：deepseek-chat");
    expect(invoke.textContent).toContain("温度：0.7");

    expect(callsOf(k, "skillStore", "get")).toEqual([{ id: "sk-1" }]);
    expect(callsOf(k, "skillStore", "toolAllowlist")).toEqual([{ id: "sk-1" }]);
  });

  it("无 legacy 的技能不显示旧字段区块；工具白名单为空时显示未绑定提示", async () => {
    const k = setupKernel();
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-2")).getByRole("button", { name: /摘要/ })
    );
    await screen.findByTestId("skill-detail");
    expect(screen.queryByTestId("skill-legacy")).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId("skill-tools-empty").textContent).toContain("未绑定任何工具");
    });
    expect(screen.getByTestId("skill-invoke-lite").textContent).toBe("对话（lite）模式：不可用");
    expect(screen.getByTestId("skill-invoke-preview").textContent).toContain("允许工具：无");
  });
});

describe("新建 / 编辑 / 删除 / 开关 / 重新生成投影", () => {
  it("新建：名称必填校验不发 save；填写后 save wire = {skill:{...}}（无 id、trims、tools 按行、tags 去重）", async () => {
    const k = setupKernel();
    await ready(k);
    click("skills-new");
    await screen.findByTestId("skill-editor");
    expect(screen.getByTestId("skill-editor-title").textContent).toBe("新建技能");

    click("skill-editor-save");
    expect(screen.getByTestId("skill-field-error-name").textContent).toBe("名称不能为空");
    expect(callsOf(k, "skillStore", "save")).toHaveLength(0);

    setValue("skill-field-name", "  新技能  ");
    setValue("skill-field-description", "一条描述");
    setValue("skill-field-category", "通用");
    setValue("skill-field-model", "deepseek-chat");
    setValue("skill-field-tags", "写作, 总结，写作");
    setValue("skill-field-prompt", "你是新技能。");
    setValue("skill-field-tools", "srv-1/t1\n\nmcp__srv-2__echo");
    setValue("skill-field-memory-tags", "偏好, 风格");
    fireEvent.click(within(screen.getByTestId("skill-editor")).getByRole("checkbox"));
    expect(screen.queryByTestId("skill-field-error-name")).toBeNull();

    click("skill-editor-save");
    await screen.findByTestId("skill-detail");
    expect(callsOf(k, "skillStore", "save")).toEqual([
      {
        skill: {
          name: "新技能",
          description: "一条描述",
          systemPrompt: "你是新技能。",
          model: "deepseek-chat",
          temperature: null,
          category: "通用",
          tags: ["写作", "总结"],
          tools: ["srv-1/t1", "mcp__srv-2__echo"],
          memoryTags: ["偏好", "风格"],
          liteEnabled: true,
        },
      },
    ]);
    expect(screen.getByTestId("skills-notice").textContent).toBe("已保存技能「新技能」");
    // 保存后自动选中新技能并重新拉取列表
    expect(callsOf(k, "skillStore", "get").at(-1)).toEqual({ id: "sk-new" });
    expect(callsOf(k, "skillStore", "list").length).toBeGreaterThanOrEqual(2);
  });

  it("编辑：字段回填；温度越界报错不发 save；合法后 save 携带 id 与新温度", async () => {
    const k = setupKernel();
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-1")).getByRole("button", { name: /写作助手/ })
    );
    await screen.findByTestId("skill-detail");
    click("skill-detail-edit");
    await screen.findByTestId("skill-editor");
    expect(screen.getByTestId("skill-editor-title").textContent).toBe("编辑：写作助手");
    expect((screen.getByTestId("skill-field-name") as HTMLInputElement).value).toBe("写作助手");
    expect((screen.getByTestId("skill-field-temperature") as HTMLInputElement).value).toBe("0.7");
    expect((screen.getByTestId("skill-field-tools") as HTMLTextAreaElement).value).toBe(
      "srv-1/t1\nplugin/echo/say [x]\n??"
    );

    setValue("skill-field-temperature", "5");
    click("skill-editor-save");
    expect(screen.getByTestId("skill-field-error-temperature").textContent).toBe(
      "温度必须是 0–2 之间的数字"
    );
    expect(callsOf(k, "skillStore", "save")).toHaveLength(0);

    setValue("skill-field-temperature", "1.2");
    setValue("skill-field-name", "写作助手 Pro");
    expect(screen.queryByTestId("skill-field-error-temperature")).toBeNull();
    click("skill-editor-save");
    await screen.findByTestId("skills-notice");
    expect(callsOf(k, "skillStore", "save")).toEqual([
      {
        skill: {
          id: "sk-1",
          name: "写作助手 Pro",
          description: "帮你润色段落",
          systemPrompt: "你是写作助手。",
          model: "deepseek-chat",
          temperature: 1.2,
          category: "写作",
          tags: ["写作", "润色"],
          tools: ["srv-1/t1", "plugin/echo/say [x]", "??"],
          memoryTags: ["偏好"],
          liteEnabled: true,
        },
      },
    ]);
  });

  it("取消编辑不调用 save 并回到详情", async () => {
    const k = setupKernel();
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-1")).getByRole("button", { name: /写作助手/ })
    );
    await screen.findByTestId("skill-detail");
    click("skill-detail-edit");
    await screen.findByTestId("skill-editor");
    setValue("skill-field-name", "改了但不保存");
    click("skill-editor-cancel");
    await screen.findByTestId("skill-detail");
    expect(callsOf(k, "skillStore", "save")).toHaveLength(0);
    expect(screen.getByTestId("skill-detail-name").textContent).toBe("写作助手");
  });

  it("保存成功但 SKILL.md 投影失败 → 错误提示携带投影错误（不回滚）", async () => {
    const k = setupKernel({
      save: () => ({
        skill: { ...SKILL_A, id: "sk-1", name: "写作助手" },
        created: false,
        projection: { ok: false, error: "EACCES: skills/writing-helper/SKILL.md" },
      }),
    });
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-1")).getByRole("button", { name: /写作助手/ })
    );
    await screen.findByTestId("skill-detail");
    click("skill-detail-edit");
    await screen.findByTestId("skill-editor");
    click("skill-editor-save");
    await waitFor(() => {
      const notice = screen.getByTestId("skills-notice");
      expect(notice.getAttribute("data-kind")).toBe("error");
      expect(notice.textContent).toBe(
        "已保存技能「写作助手」，但 SKILL.md 投影失败：EACCES: skills/writing-helper/SKILL.md"
      );
    });
  });

  it("对话模式开关（启用/停用）：save 携带全部字段并翻转 liteEnabled；详情徽章同步", async () => {
    const k = setupKernel();
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-1")).getByRole("button", { name: /写作助手/ })
    );
    await screen.findByTestId("skill-detail");
    const sw = screen.getByRole("switch", { name: "对话模式可用" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    await waitFor(() => {
      expect(callsOf(k, "skillStore", "save")).toHaveLength(1);
    });
    expect(callsOf(k, "skillStore", "save")[0]).toEqual({
      skill: {
        id: "sk-1",
        name: "写作助手",
        description: "帮你润色段落",
        systemPrompt: "你是写作助手。",
        model: "deepseek-chat",
        temperature: 0.7,
        category: "写作",
        tags: ["写作", "润色"],
        tools: ["srv-1/t1", "plugin/echo/say [x]", "??"],
        memoryTags: ["偏好"],
        liteEnabled: false,
      },
    });
    await waitFor(() => {
      expect(
        screen.getByRole("switch", { name: "对话模式可用" }).getAttribute("aria-checked")
      ).toBe("false");
    });
    expect(screen.getByTestId("skills-notice").textContent).toBe("已更新「对话模式可用」");
    expect(screen.getByTestId("skill-invoke-lite").textContent).toBe("对话（lite）模式：不可用");
    expect(screen.getByTestId("skill-row-sk-1").textContent).not.toContain("对话可用");
  });

  it("删除两步确认：首次点击只出现确认；取消无调用；确认后 delete {id} + 重拉列表 + 清空选中", async () => {
    const k = setupKernel();
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-1")).getByRole("button", { name: /写作助手/ })
    );
    await screen.findByTestId("skill-detail");

    click("skill-detail-delete");
    expect(screen.getByTestId("skill-delete-confirm-text").textContent).toBe(
      "确定删除技能「写作助手」？"
    );
    expect(callsOf(k, "skillStore", "delete")).toHaveLength(0);
    click("skill-detail-cancel-delete");
    expect(screen.queryByTestId("skill-delete-confirm-text")).toBeNull();
    expect(callsOf(k, "skillStore", "delete")).toHaveLength(0);

    click("skill-detail-delete");
    click("skill-detail-confirm-delete");
    await waitFor(() => {
      expect(callsOf(k, "skillStore", "delete")).toEqual([{ id: "sk-1" }]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("skills-notice").textContent).toBe("已删除技能「写作助手」");
    });
    expect(screen.queryByTestId("skill-detail")).toBeNull();
    expect(screen.getByTestId("skills-select-hint")).toBeTruthy();
    expect(callsOf(k, "skillStore", "list").length).toBeGreaterThanOrEqual(2);
  });

  it("列表行内删除确认同样走 delete {id}", async () => {
    const k = setupKernel();
    await ready(k);
    click("skill-delete-sk-2");
    click("skill-confirm-delete-sk-2");
    await waitFor(() => {
      expect(callsOf(k, "skillStore", "delete")).toEqual([{ id: "sk-2" }]);
    });
  });

  it("重新生成投影：regenerate {} 后提示写入/未变/移除数量并重拉状态", async () => {
    const k = setupKernel();
    await ready(k);
    click("skills-regenerate");
    await waitFor(() => {
      expect(callsOf(k, "skillStore", "regenerate")).toEqual([{}]);
    });
    await waitFor(() => {
      expect(screen.getByTestId("skills-notice").textContent).toBe(
        "已重新生成 SKILL.md：写入 1，未变 2，移除 1"
      );
    });
    expect(callsOf(k, "skillStore", "projectionStatus").length).toBeGreaterThanOrEqual(2);
  });

  it("写入动作返回 SCHEMA_TOO_NEW → 只读横幅出现且写入口禁用", async () => {
    const k = setupKernel();
    await ready(k);
    fireEvent.click(
      within(screen.getByTestId("skill-row-sk-1")).getByRole("button", { name: /写作助手/ })
    );
    await screen.findByTestId("skill-detail");
    k.failNext("skillStore", "save", "SCHEMA_TOO_NEW", "written by 0.7.0");
    fireEvent.click(screen.getByRole("switch", { name: "对话模式可用" }));
    const banner = await screen.findByTestId("skills-readonly");
    expect(banner.textContent).toBe("数据由更新版本写入（SCHEMA_TOO_NEW），当前为只读视图");
    expect((screen.getByTestId("skills-new") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("skill-detail-edit") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("skills-notice").textContent).toContain("技能面板已切换为只读");
  });
});

describe("DSH 原生 skills 只读目录", () => {
  it("切到原生目录 tab：经 session/list → skills/list 只读拉取并展示（/name、模型可调用）", async () => {
    const k = setupKernel();
    await ready(k);
    expect(callsOf(k, "session", "list")).toEqual([{ _request: {} }]);
    expect(callsOf(k, "skills", "list")).toEqual([{ request: { sessionId: "s-1" } }]);

    fireEvent.click(screen.getByRole("tab", { name: "DSH 原生目录" }));
    const catalog = await screen.findByTestId("skills-native-catalog");
    expect(catalog.textContent).toContain("DSH 原生技能目录（只读）");
    expect(screen.getByTestId("skills-native-count").textContent).toBe("当前会话可见 1 个原生技能");
    const row = screen.getByTestId("skills-native-row-w5c-catalog-skill");
    expect(row.textContent).toContain("/w5c-catalog-skill");
    expect(row.textContent).toContain("discoverable through skills/list");
    expect(row.textContent).toContain("模型可调用");
  });

  it("skills/list 失败 → 原生目录优雅降级提示（含原因），可返回技能库；技能库仍可用", async () => {
    const k = setupKernel({
      native: () => {
        throw Object.assign(new Error("skills/list not registered"), { code: "gateway/not-found" });
      },
    });
    renderPanel(k, { params: "tab=native" });
    const box = await screen.findByTestId("skills-native-unavailable");
    expect(box.textContent).toContain("DSH 原生技能目录不可用，已降级为仅显示技能库（skillStore）");
    expect(screen.getByTestId("skills-native-reason").textContent).toBe(
      "原因：gateway/not-found: skills/list not registered"
    );

    click("skills-native-back");
    await screen.findByTestId("skills-list");
    expect(screen.getByTestId("skill-row-sk-1")).toBeTruthy();
  });

  it("没有可用会话 → 不调用 skills/list，提示无会话并降级", async () => {
    const k = setupKernel({ sessions: { items: [] } });
    renderPanel(k, { params: "tab=native" });
    await screen.findByTestId("skills-native-unavailable");
    expect(screen.getByTestId("skills-native-no-session").textContent).toBe(
      "当前没有可用的会话，无法读取原生目录"
    );
    expect(callsOf(k, "skills", "list")).toHaveLength(0);
  });

  it("原生目录为空 → 空态提示", async () => {
    const k = setupKernel({ native: () => ({ skills: [] }) });
    renderPanel(k, { params: "tab=native" });
    const empty = await screen.findByTestId("skills-native-empty");
    expect(empty.textContent).toContain("原生技能目录为空");
    expect(screen.getByTestId("skills-native-count").textContent).toBe("当前会话可见 0 个原生技能");
  });
});

describe("刷新", () => {
  it("点刷新重新拉取 skillStore/list + projectionStatus（显示加载态后恢复）", async () => {
    const k = setupKernel();
    await ready(k);
    expect(callsOf(k, "skillStore", "list")).toHaveLength(1);
    click("skills-refresh");
    await waitFor(() => {
      expect(callsOf(k, "skillStore", "list")).toHaveLength(2);
    });
    await screen.findByTestId("skills-list");
    expect(callsOf(k, "skillStore", "projectionStatus")).toHaveLength(2);
  });
});
