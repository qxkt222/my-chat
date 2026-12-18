// lib/websearch/providers.test.ts — 17 家服务商清单、顺序与 key 设置键命名（契约 §2.2）
import { describe, it, expect } from "vitest";
import {
  SEARCH_PROVIDERS,
  SEARCH_PROVIDER_IDS,
  SEARCH_KEY_PROVIDER_IDS,
  getSearchProvider,
  providerKeySetting,
} from "./providers";

const EXPECTED_IDS = [
  "zhipu",
  "yuanbao",
  "stepfun",
  "deepseek",
  "bocha",
  "tavily",
  "exa",
  "jina",
  "firecrawl",
  "parallel",
  "querit",
  "searchapi",
  "serply",
  "serpkite",
  "desearch",
  "searxng",
  "duckduckgo",
];

describe("SEARCH_PROVIDERS", () => {
  it("固定顺序 17 家（契约 §2.2）", () => {
    expect(SEARCH_PROVIDERS.map((p) => p.id)).toEqual(EXPECTED_IDS);
    expect(SEARCH_PROVIDER_IDS).toEqual(EXPECTED_IDS);
    expect(SEARCH_PROVIDER_IDS).toHaveLength(17);
  });

  it("key 策略：14 家必填 + firecrawl 可选；searxng / duckduckgo 免费无 key", () => {
    const needsKey = SEARCH_PROVIDERS.filter((p) => p.needsKey).map((p) => p.id);
    expect(needsKey).toHaveLength(14);
    expect(needsKey).not.toContain("firecrawl");
    expect(needsKey).not.toContain("duckduckgo");
    expect(needsKey).not.toContain("searxng");

    const firecrawl = getSearchProvider("firecrawl");
    expect(firecrawl).toEqual({
      id: "firecrawl",
      needsKey: false,
      keyOptional: true,
      defaultHost: "https://api.firecrawl.dev",
    });

    expect(getSearchProvider("duckduckgo")?.needsKey).toBe(false);
    expect(getSearchProvider("searxng")?.needsKey).toBe(false);
    expect(getSearchProvider("searxng")?.defaultHost).toBeUndefined();
  });

  it("有 key 设置键的服务商共 15 家（含 firecrawl）", () => {
    expect(SEARCH_KEY_PROVIDER_IDS).toHaveLength(15);
    expect(SEARCH_KEY_PROVIDER_IDS).toContain("firecrawl");
    expect(SEARCH_KEY_PROVIDER_IDS).not.toContain("searxng");
    expect(SEARCH_KEY_PROVIDER_IDS).not.toContain("duckduckgo");
  });

  it("getSearchProvider：已知 id 返回条目，未知返回 undefined", () => {
    expect(getSearchProvider("tavily")?.id).toBe("tavily");
    expect(getSearchProvider("unknown")).toBeUndefined();
    expect(getSearchProvider("")).toBeUndefined();
  });

  it("providerKeySetting：search_<id>_key（_key 后缀触发 DPAPI）", () => {
    expect(providerKeySetting("zhipu")).toBe("search_zhipu_key");
    expect(providerKeySetting("tavily")).toBe("search_tavily_key");
    expect(providerKeySetting("desearch")).toBe("search_desearch_key");
    for (const id of SEARCH_KEY_PROVIDER_IDS) {
      expect(providerKeySetting(id)).toBe(`search_${id}_key`);
      expect(providerKeySetting(id).endsWith("_key")).toBe(true);
    }
  });
});
