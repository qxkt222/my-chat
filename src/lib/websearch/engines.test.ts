// lib/websearch/engines.test.ts — 跳转引擎模板、buildJumpUrl、自定义引擎校验、外链打开
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  openUrl: vi.fn<(url: string) => Promise<void>>(),
  logDiag: vi.fn<(message: string) => void>(),
  showToast: vi.fn<(type: string, message: string) => void>(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("@/lib/ipc/diag", () => ({ logDiag: mocks.logDiag }));
vi.mock("@/components/ui/Toast", () => ({ showToast: mocks.showToast }));
vi.mock("@/lib/i18n", () => ({ t: (key: string) => key }));

import {
  JUMP_ENGINES,
  buildJumpUrl,
  parseCustomEngines,
  resolveJumpTemplate,
  openExternalUrl,
  isHttpUrl,
  CUSTOM_ENGINES_MAX,
  CUSTOM_ENGINE_NAME_MAX,
  type CustomEngine,
} from "./engines";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.openUrl.mockResolvedValue(undefined);
});

describe("JUMP_ENGINES 预置跳转引擎", () => {
  it("通用 5 + 站内 6，共 11 个且顺序固定", () => {
    expect(JUMP_ENGINES).toHaveLength(11);
    expect(JUMP_ENGINES.filter((e) => e.group === "general").map((e) => e.id)).toEqual([
      "bing",
      "google",
      "duckduckgo",
      "baidu",
      "sogou",
    ]);
    expect(JUMP_ENGINES.filter((e) => e.group === "site").map((e) => e.id)).toEqual([
      "github",
      "bilibili",
      "zhihu",
      "youtube",
      "weibo",
      "xiaohongshu",
    ]);
  });

  it("模板与契约 §2.3 逐字一致，均含 {query}", () => {
    const templates = Object.fromEntries(JUMP_ENGINES.map((e) => [e.id, e.template]));
    expect(templates).toEqual({
      bing: "https://www.bing.com/search?q={query}",
      google: "https://www.google.com/search?q={query}",
      duckduckgo: "https://duckduckgo.com/?q={query}",
      baidu: "https://www.baidu.com/s?wd={query}",
      sogou: "https://www.sogou.com/web?query={query}",
      github: "https://github.com/search?q={query}",
      bilibili: "https://search.bilibili.com/all?keyword={query}",
      zhihu: "https://www.zhihu.com/search?type=content&q={query}",
      youtube: "https://www.youtube.com/results?search_query={query}",
      weibo: "https://s.weibo.com/weibo?q={query}",
      xiaohongshu: "https://www.xiaohongshu.com/search_result?keyword={query}",
    });
    for (const e of JUMP_ENGINES) {
      expect(e.template).toContain("{query}");
      expect(e.name.length).toBeGreaterThan(0);
    }
  });
});

describe("buildJumpUrl", () => {
  it("用 encodeURIComponent 替换 {query}", () => {
    expect(buildJumpUrl("https://www.bing.com/search?q={query}", "a b&c=中文")).toBe(
      "https://www.bing.com/search?q=a%20b%26c%3D%E4%B8%AD%E6%96%87"
    );
  });

  it("模板含多个 {query} 全部替换", () => {
    expect(buildJumpUrl("https://x.test/?a={query}&b={query}", "hi")).toBe(
      "https://x.test/?a=hi&b=hi"
    );
  });

  it("query 内的 $& / {query} 字面按普通文本编码", () => {
    const url = buildJumpUrl("https://x.test/?q={query}", "$&{query}");
    expect(url).toBe("https://x.test/?q=%24%26%7Bquery%7D");
  });

  it("空 query 替换为空串", () => {
    expect(buildJumpUrl("https://www.baidu.com/s?wd={query}", "")).toBe(
      "https://www.baidu.com/s?wd="
    );
  });
});

describe("parseCustomEngines", () => {
  const valid = { id: "my_search-1", name: "Mine", template: "https://my.test/?q={query}" };

  it("解析合法条目并 trim name/template", () => {
    const raw = JSON.stringify([
      { id: "my_search-1", name: "  Mine  ", template: "  https://my.test/?q={query}  " },
    ]);
    expect(parseCustomEngines(raw)).toEqual([valid]);
  });

  it("坏 JSON / 非数组 / 空串 → []", () => {
    expect(parseCustomEngines("")).toEqual([]);
    expect(parseCustomEngines("   ")).toEqual([]);
    expect(parseCustomEngines("{not json")).toEqual([]);
    expect(parseCustomEngines('{"id":"a"}')).toEqual([]);
    expect(parseCustomEngines("null")).toEqual([]);
    expect(parseCustomEngines("123")).toEqual([]);
  });

  it("丢弃非法项：id 格式 / name 空或过长 / template 无 {query} 或非 http(s) / 非对象", () => {
    const items: unknown[] = [
      null,
      "string",
      { id: "BadUpper", name: "x", template: "https://a.test/?q={query}" },
      { id: "has space", name: "x", template: "https://a.test/?q={query}" },
      { id: "a".repeat(33), name: "x", template: "https://a.test/?q={query}" },
      { id: "", name: "x", template: "https://a.test/?q={query}" },
      { id: "n1", name: "   ", template: "https://a.test/?q={query}" },
      { id: "n2", name: "x".repeat(41), template: "https://a.test/?q={query}" },
      { id: "t1", name: "x", template: "https://a.test/search" },
      { id: "t2", name: "x", template: "ftp://a.test/?q={query}" },
      { id: "t3", name: "x", template: "javascript:alert({query})" },
      { id: "t4", name: "x", template: "//a.test/?q={query}" },
      { id: 123, name: "x", template: "https://a.test/?q={query}" },
    ];
    expect(parseCustomEngines(JSON.stringify(items))).toEqual([]);
  });

  it("边界长度可接受（id 32 字 / name 40 字 / http 模板）", () => {
    const item = {
      id: "a".repeat(32),
      name: "名".repeat(CUSTOM_ENGINE_NAME_MAX),
      template: "http://a.test/?q={query}",
    };
    expect(parseCustomEngines(JSON.stringify([item]))).toEqual([item]);
  });

  it("重复 id 保留先出现项", () => {
    const raw = JSON.stringify([
      { id: "dup", name: "First", template: "https://a.test/?q={query}" },
      { id: "dup", name: "Second", template: "https://b.test/?q={query}" },
    ]);
    expect(parseCustomEngines(raw)).toEqual([
      { id: "dup", name: "First", template: "https://a.test/?q={query}" },
    ]);
  });

  it("最多保留 20 条", () => {
    const items = Array.from({ length: 25 }, (_, i) => ({
      id: `e${i}`,
      name: `E${i}`,
      template: `https://e${i}.test/?q={query}`,
    }));
    const out = parseCustomEngines(JSON.stringify(items));
    expect(out).toHaveLength(CUSTOM_ENGINES_MAX);
    expect(out[0]?.id).toBe("e0");
    expect(out[19]?.id).toBe("e19");
  });
});

describe("resolveJumpTemplate", () => {
  const custom: CustomEngine[] = [
    { id: "mine", name: "Mine", template: "https://mine.test/?q={query}" },
    { id: "github", name: "Override", template: "https://override.test/?q={query}" },
  ];

  it("预置引擎返回预置模板", () => {
    expect(resolveJumpTemplate("bing", custom)).toBe("https://www.bing.com/search?q={query}");
    expect(resolveJumpTemplate("xiaohongshu", [])).toBe(
      "https://www.xiaohongshu.com/search_result?keyword={query}"
    );
  });

  it("自定义引擎返回自定义模板", () => {
    expect(resolveJumpTemplate("mine", custom)).toBe("https://mine.test/?q={query}");
  });

  it("与预置同名时预置优先", () => {
    expect(resolveJumpTemplate("github", custom)).toBe("https://github.com/search?q={query}");
  });

  it("不存在返回 null", () => {
    expect(resolveJumpTemplate("ghost", custom)).toBeNull();
    expect(resolveJumpTemplate("", [])).toBeNull();
  });
});

describe("openExternalUrl", () => {
  it("https / http 地址交给 openUrl", async () => {
    await openExternalUrl("https://example.com/a?b=1");
    expect(mocks.openUrl).toHaveBeenCalledWith("https://example.com/a?b=1");
    await openExternalUrl("http://localhost:8888/x");
    expect(mocks.openUrl).toHaveBeenCalledWith("http://localhost:8888/x");
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.logDiag).not.toHaveBeenCalled();
  });

  it("isHttpUrl 只认 http/https", () => {
    expect(isHttpUrl("https://a.test")).toBe(true);
    expect(isHttpUrl("http://a.test")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("file:///C:/a")).toBe(false);
    expect(isHttpUrl("mailto:a@b.c")).toBe(false);
    expect(isHttpUrl("not a url")).toBe(false);
    expect(isHttpUrl("")).toBe(false);
  });

  it("非法协议：不调 openUrl，记 logDiag + toast", async () => {
    await openExternalUrl("javascript:alert(1)");
    await openExternalUrl("not-a-url");
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(mocks.logDiag).toHaveBeenCalledTimes(2);
    expect(mocks.showToast).toHaveBeenCalledTimes(2);
    expect(mocks.showToast).toHaveBeenCalledWith("error", "search.error.openFailed");
  });

  it("openUrl 失败：不抛错，记 logDiag + toast", async () => {
    mocks.openUrl.mockRejectedValueOnce(new Error("opener down"));
    await expect(openExternalUrl("https://example.com")).resolves.toBeUndefined();
    expect(mocks.logDiag).toHaveBeenCalledWith("openExternalUrl failed: opener down");
    expect(mocks.showToast).toHaveBeenCalledWith("error", "search.error.openFailed");
  });
});
