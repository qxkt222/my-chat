// plugin/interpreter.test.ts — 声明式清单 → ChatPlugin hooks
//
// 覆盖四条能力映射：commands / transforms / prompts / capabilities。
// 命令只做字符串模板替换，不允许任何形式的脚本求值。

import { describe, it, expect, vi } from "vitest";
import type { Message } from "@/types";
import type { PluginContext } from "./types";
import type { PluginRecord } from "./schema";
import { toPluginRecord, validatePluginManifest } from "./schema";
import {
  applyTransforms,
  buildConversationText,
  createDeclarativePlugin,
  renderTemplate,
} from "./interpreter";

const messages: Message[] = [
  { id: "m1", role: "user", content: "你好", timestamp: "2026-01-01T00:00:00.000Z" },
  {
    id: "m2",
    role: "assistant",
    content: "你好，有什么可以帮你？",
    timestamp: "2026-01-01T00:00:01.000Z",
  },
];

function makeRecord(raw: Record<string, unknown>): PluginRecord {
  const result = validatePluginManifest({
    schemaVersion: 1,
    id: "test.demo",
    name: "Demo",
    version: "1.0.0",
    ...raw,
  });
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return toPluginRecord(result.value, true);
}

function makeContext(): PluginContext {
  return {
    pluginId: "test.demo",
    notify: vi.fn(),
    getConversationMessages: () => messages,
  };
}

describe("renderTemplate", () => {
  it("替换已知变量，未知变量原样保留", () => {
    expect(renderTemplate("A {{x}} B {{y}}", { x: "1" })).toBe("A 1 B {{y}}");
    expect(renderTemplate("{{ spaced }}", { spaced: "ok" })).toBe("ok");
  });
});

describe("buildConversationText", () => {
  it("包含双方内容并标注角色", () => {
    const text = buildConversationText(messages);
    expect(text).toContain("用户");
    expect(text).toContain("你好");
    expect(text).toContain("AI");
    expect(text).toContain("有什么可以帮你");
  });

  it("超长时保留最近的部分", () => {
    const text = buildConversationText(messages, 10);
    expect(text).toHaveLength(10);
    expect(text.endsWith("？")).toBe(true);
  });
});

describe("commands → onCommand", () => {
  it("按命令名匹配并渲染 {{conversation}} / {{args}}", async () => {
    const plugin = createDeclarativePlugin(
      makeRecord({
        commands: [
          { name: "summarize", description: "总结", template: "总结：{{conversation}} / {{args}}" },
        ],
      })
    );
    const onCommand = plugin.hooks.onCommand;
    expect(onCommand).toBeDefined();
    if (!onCommand) return;

    const result = await onCommand("summarize", "补充", makeContext());
    expect(result).toContain("总结：");
    expect(result).toContain("你好，有什么可以帮你？");
    expect(result).toContain("/ 补充");
  });

  it("未知命令返回 null，交给后面的插件", async () => {
    const plugin = createDeclarativePlugin(
      makeRecord({ commands: [{ name: "known", template: "x" }] })
    );
    const onCommand = plugin.hooks.onCommand;
    if (!onCommand) throw new Error("onCommand 未生成");
    await expect(onCommand("unknown", "", makeContext())).resolves.toBeNull();
  });

  it("没有 commands 时不注册 onCommand", () => {
    const plugin = createDeclarativePlugin(
      makeRecord({ prompts: [{ id: "p", label: "P", template: "x" }] })
    );
    expect(plugin.hooks.onCommand).toBeUndefined();
  });
});

describe("transforms → beforeSend / afterResponse", () => {
  const transforms = [{ id: "strip", pattern: "\\s+", replacement: " ", stage: "both" as const }];

  it("缺省 stage=both：发送前与回复后都生效", () => {
    expect(applyTransforms("a   b", transforms, "input")).toBe("a b");
    expect(applyTransforms("c   d", transforms, "output")).toBe("c d");
  });

  it("stage=input 只改发送前", () => {
    const plugin = createDeclarativePlugin(
      makeRecord({ transforms: [{ id: "in", pattern: "x", replacement: "y", stage: "input" }] })
    );
    expect(plugin.hooks.beforeSend).toBeDefined();
    expect(plugin.hooks.afterResponse).toBeUndefined();
    expect(plugin.hooks.beforeSend?.("x", makeContext())).toBe("y");
  });

  it("stage=output 只改回复后", () => {
    const plugin = createDeclarativePlugin(
      makeRecord({ transforms: [{ id: "out", pattern: "x", replacement: "y", stage: "output" }] })
    );
    expect(plugin.hooks.beforeSend).toBeUndefined();
    expect(plugin.hooks.afterResponse).toBeDefined();
    expect(plugin.hooks.afterResponse?.("x", makeContext())).toBe("y");
  });
});

describe("prompts / capabilities", () => {
  it("prompts 暴露给 UI，manifest 与来源正确", () => {
    const plugin = createDeclarativePlugin(
      makeRecord({
        prompts: [{ id: "daily", label: "日报", template: "写日报" }],
        commands: [{ name: "go", template: "x" }],
      })
    );
    expect(plugin.source).toBe("installed");
    expect(plugin.prompts).toEqual([{ id: "daily", label: "日报", template: "写日报" }]);
    expect(plugin.capabilities).toEqual(["command", "prompt"]);
    expect(plugin.manifest.id).toBe("test.demo");
    expect(plugin.enabled).toBe(true);
  });
});
