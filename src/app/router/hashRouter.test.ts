// src/app/router/hashRouter.test.ts — 路由别名 / 回退 dashboard / 深链参数（FC-13）。
import { describe, expect, it } from "vitest";
import { BUILTIN_PANEL_IDS } from "@/panels/loaders";
import {
  LEGACY_APP_PLUGINS_TAB,
  LEGACY_SETTINGS_TABS,
  NEW_SETTINGS_TABS,
  ROUTE_ALIASES,
  SETTINGS_TAB_ALIASES,
  buildHash,
  normalizeTargetHash,
  parseHash,
  parseParams,
  resolveRoute,
  serializeParams,
} from "./hashRouter";

const known = (id: string): boolean => (BUILTIN_PANEL_IDS as readonly string[]).includes(id);

describe("parseHash / buildHash（宽容解析）", () => {
  it("解析 #/panel?k=v；容忍无 #、尾斜杠、裸面板名", () => {
    expect(parseHash("#/chat?conv=abc")).toEqual({ panelId: "chat", params: { conv: "abc" } });
    expect(parseHash("chat")).toEqual({ panelId: "chat", params: {} });
    expect(parseHash("#/chat/")).toEqual({ panelId: "chat", params: {} });
    expect(parseHash("/chat/")).toEqual({ panelId: "chat", params: {} });
    expect(parseHash("")).toEqual({ panelId: "dashboard", params: {} });
    expect(parseHash("#")).toEqual({ panelId: "dashboard", params: {} });
  });

  it("坏 %xx 原样保留；重复键后者覆盖；空键跳过", () => {
    expect(parseParams("a=%E0%A4%A&b=1&b=2&&=x&c=")).toEqual({ a: "%E0%A4%A", b: "2", c: "" });
    expect(parseHash("#/chat?title=%E4%BD%A0%E5%A5%BD")).toEqual({
      panelId: "chat",
      params: { title: "你好" },
    });
  });

  it("buildHash / serializeParams 往返", () => {
    expect(buildHash("chat")).toBe("#/chat");
    expect(buildHash("settings", { tab: "appearance" })).toBe("#/settings?tab=appearance");
    expect(buildHash("games", { play: "snake", standalone: "1" })).toBe(
      "#/games?play=snake&standalone=1"
    );
    expect(serializeParams({ "a b": "c&d" })).toBe("a%20b=c%26d");
    expect(parseHash(buildHash("notes", { id: "n/1" })).params).toEqual({ id: "n/1" });
  });

  it("normalizeTargetHash：接住 #/panel、/panel、裸 panelId", () => {
    expect(normalizeTargetHash("#/chat?conv=1")).toBe("#/chat?conv=1");
    expect(normalizeTargetHash("#chat")).toBe("#/chat");
    expect(normalizeTargetHash("/chat")).toBe("#/chat");
    expect(normalizeTargetHash("chat")).toBe("#/chat");
    expect(normalizeTargetHash("settings?tab=voice")).toBe("#/settings?tab=voice");
  });
});

describe("resolveRoute（别名 / 回退 / 空间）", () => {
  it("旧 legacyView 别名：translation→translate、drawing→draw、home→dashboard", () => {
    expect(ROUTE_ALIASES["translation"]).toBe("translate");
    expect(ROUTE_ALIASES["drawing"]).toBe("draw");
    const r1 = resolveRoute("#/translation", { isKnown: known });
    expect(r1.panelId).toBe("translate");
    expect(r1.redirected).toBe(true);
    const r2 = resolveRoute("#/drawing?x=1", { isKnown: known });
    expect(r2.panelId).toBe("draw");
    expect(r2.params).toEqual({ x: "1" });
    expect(resolveRoute("#/home", { isKnown: known }).panelId).toBe("dashboard");
  });

  it("settings 旧 tab 别名：performance → reports（页内）、reports 保持、app-plugins → plugins?tab=installed（跨面板）", () => {
    expect(SETTINGS_TAB_ALIASES["performance"]).toBe("reports");
    expect(LEGACY_APP_PLUGINS_TAB).toBe("app-plugins");
    const perf = resolveRoute("#/settings?tab=performance", { isKnown: known });
    expect(perf.panelId).toBe("settings");
    expect(perf.params).toEqual({ tab: "reports" });
    expect(perf.redirected).toBe(true);

    const reports = resolveRoute("#/settings?tab=reports", { isKnown: known });
    expect(reports.panelId).toBe("settings");
    expect(reports.params).toEqual({ tab: "reports" });
    expect(reports.redirected).toBe(false);

    const appPlugins = resolveRoute("#/settings?tab=app-plugins", { isKnown: known });
    expect(appPlugins.panelId).toBe("plugins");
    expect(appPlugins.params).toEqual({ tab: "installed" });
    expect(appPlugins.redirected).toBe(true);

    for (const tab of ["appearance", "generation", "data", "voice", "shortcuts", "about"]) {
      const r = resolveRoute(`#/settings?tab=${tab}`, { isKnown: known });
      expect(r.panelId).toBe("settings");
      expect(r.params).toEqual({ tab });
      expect(r.redirected).toBe(false);
    }
    expect(NEW_SETTINGS_TABS).toContain("kernel");
    expect(NEW_SETTINGS_TABS).toContain("extensions");
    expect(NEW_SETTINGS_TABS).toContain("reports");
    for (const tab of LEGACY_SETTINGS_TABS) {
      expect(
        NEW_SETTINGS_TABS.includes(tab) || tab === "app-plugins" || tab === "performance"
      ).toBe(true);
    }
  });

  it("旧 19 面板 id 全部可解析且不重定向", () => {
    const old19 = [
      "dashboard",
      "chat",
      "team",
      "translate",
      "draw",
      "knowledge",
      "skills",
      "memory",
      "mcp",
      "plugins",
      "presets",
      "models",
      "settings",
      "roleplay",
      "simulate",
      "search",
      "games",
      "characters",
      "lorebook",
    ];
    for (const id of old19) {
      const r = resolveRoute(`#/${id}`, { isKnown: known });
      expect(r.panelId).toBe(id);
      expect(r.redirected).toBe(false);
    }
  });

  it("新 8 面板 id 全部可解析；未知 id → 回退 dashboard", () => {
    for (const id of ["notes", "todo", "code", "rss", "music", "video", "gallery", "companion"]) {
      expect(resolveRoute(`#/${id}`, { isKnown: known }).panelId).toBe(id);
    }
    const unknown = resolveRoute("#/nope?x=1", { isKnown: known });
    expect(unknown.panelId).toBe("dashboard");
    expect(unknown.redirected).toBe(true);
    expect(unknown.params).toEqual({});
  });

  it("可用性回退：停用/失败的面板 → dashboard；dashboard 也不可用 → 调用方 fallback", () => {
    const unavailable = (id: string): boolean => id !== "chat";
    const r = resolveRoute("#/chat", { isKnown: known, isAvailable: unavailable });
    expect(r.panelId).toBe("dashboard");
    expect(r.redirected).toBe(true);

    const onlyTeam = (id: string): boolean => id === "team";
    const r2 = resolveRoute("#/chat", { isKnown: known, isAvailable: onlyTeam, fallback: "team" });
    expect(r2.panelId).toBe("team");
  });

  it("深链参数原样保留：games?play=snake&standalone=1；video?mini=<id>", () => {
    const games = resolveRoute("#/games?play=snake&standalone=1", {
      isKnown: known,
      spaceOf: () => "entertain",
    });
    expect(games.panelId).toBe("games");
    expect(games.params).toEqual({ play: "snake", standalone: "1" });
    expect(games.space).toBe("entertain");
    const video = resolveRoute("#/video?mini=v1", { isKnown: known });
    expect(video.params).toEqual({ mini: "v1" });
  });

  it("跨空间深链带出面板 space（调用方据此自动切空间）", () => {
    const spaceOf = (id: string): "work" | "entertain" =>
      id === "games" || id === "music" ? "entertain" : "work";
    expect(resolveRoute("#/music", { isKnown: known, spaceOf }).space).toBe("entertain");
    expect(resolveRoute("#/notes", { isKnown: known, spaceOf }).space).toBe("work");
  });

  it("未提供 isKnown 时默认按 27 个内置 id 校验", () => {
    expect(resolveRoute("#/notes").panelId).toBe("notes");
    expect(resolveRoute("#/definitely-not-a-panel").panelId).toBe("dashboard");
  });
});
