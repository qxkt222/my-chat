// @vitest-environment jsdom
// src/shell/theme.test.ts — 主题/强调色/空间气质（domTheme + createThemeApplier + applyShellDocument）。
import { afterEach, describe, expect, it } from "vitest";
import {
  ACCENT_PRESET_LIST,
  THEME_PREFERENCE_LIST,
  applyAccent,
  applySpace,
  applyTheme,
  isAccentPreset,
  isSpaceName,
  isThemePreference,
  prefersDarkFrom,
  resolveTheme,
} from "./domTheme";
import { createThemeApplier } from "./theme";
import { applyShellDocument } from "./useShellDocumentSync";
import { resetShellStoreForTests, useShellStore } from "./state/shellStore";

afterEach(() => {
  resetShellStoreForTests();
  document.documentElement.classList.remove("dark");
  delete document.body.dataset["space"];
  delete document.body.dataset["accent"];
  delete document.documentElement.dataset["space"];
  delete document.documentElement.dataset["accent"];
});

function fakeWindow(prefersDark: boolean) {
  const listeners = new Set<() => void>();
  const mq = {
    matches: prefersDark,
    addEventListener: (_type: "change", cb: () => void) => {
      listeners.add(cb);
    },
    removeEventListener: (_type: "change", cb: () => void) => {
      listeners.delete(cb);
    },
  };
  const win = {
    matchMedia: () => mq,
  } as unknown as Window;
  return {
    win,
    mq,
    flip(next: boolean) {
      mq.matches = next;
      for (const cb of [...listeners]) cb();
    },
    listenerCount: () => listeners.size,
  };
}

describe("domTheme 纯函数", () => {
  it("枚举与守卫：5 个强调色、3 个主题偏好、2 个空间", () => {
    expect(ACCENT_PRESET_LIST).toEqual(["blue", "cyan", "purple", "orange", "green"]);
    expect(THEME_PREFERENCE_LIST).toEqual(["light", "dark", "system"]);
    for (const a of ACCENT_PRESET_LIST) expect(isAccentPreset(a)).toBe(true);
    expect(isAccentPreset("red")).toBe(false);
    expect(isAccentPreset(null)).toBe(false);
    expect(isThemePreference("system")).toBe(true);
    expect(isThemePreference("auto")).toBe(false);
    expect(isSpaceName("work")).toBe(true);
    expect(isSpaceName("entertain")).toBe(true);
    expect(isSpaceName("play")).toBe(false);
  });

  it("resolveTheme：light/dark 固定；system 跟随 prefersDark", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("applyTheme/applySpace/applyAccent 写文档属性；不破坏 html 上其它 class", () => {
    document.documentElement.classList.add("other");
    applyTheme(document, "dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("other")).toBe(true);
    applyTheme(document, "light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    applySpace(document, "entertain");
    expect(document.body.dataset["space"]).toBe("entertain");
    expect(document.documentElement.dataset["space"]).toBe("entertain");
    applyAccent(document, "green");
    expect(document.body.dataset["accent"]).toBe("green");
    expect(document.documentElement.dataset["accent"]).toBe("green");
    document.documentElement.classList.remove("other");
  });

  it("prefersDarkFrom：无 window / matchMedia 抛错 → false；正常读 matches", () => {
    expect(prefersDarkFrom(undefined)).toBe(false);
    expect(prefersDarkFrom({} as Window)).toBe(false);
    expect(prefersDarkFrom(fakeWindow(true).win)).toBe(true);
    expect(prefersDarkFrom(fakeWindow(false).win)).toBe(false);
    const throwing = {
      matchMedia: () => {
        throw new Error("no matchMedia");
      },
    } as unknown as Window;
    expect(prefersDarkFrom(throwing)).toBe(false);
  });
});

describe("createThemeApplier", () => {
  it("system 跟随 prefers-color-scheme；系统切换时更新 html.dark；dispose 摘除监听", () => {
    const fake = fakeWindow(true);
    const applier = createThemeApplier(document, fake.win);
    applier.sync({ theme: "system", space: "work", accent: "blue", spaceTone: true });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.body.dataset["space"]).toBe("work");
    expect(document.body.dataset["accent"]).toBe("blue");
    expect(fake.listenerCount()).toBe(1);
    fake.flip(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    fake.flip(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    applier.sync({ theme: "light", space: "work", accent: "blue", spaceTone: true });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    applier.dispose();
    expect(fake.listenerCount()).toBe(0);
  });

  it("spaceTone=false 时无论空间都应用紧凑（data-space=work）；缺省读 store 的 spaceTone", () => {
    const applier = createThemeApplier(document, undefined);
    applier.sync({ theme: "dark", space: "entertain", accent: "purple", spaceTone: true });
    expect(document.body.dataset["space"]).toBe("entertain");
    expect(document.body.dataset["accent"]).toBe("purple");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    applier.sync({ theme: "dark", space: "entertain", accent: "purple", spaceTone: false });
    expect(document.body.dataset["space"]).toBe("work");

    useShellStore.getState().setSpaceTone(false);
    applier.sync({ theme: "dark", space: "entertain", accent: "orange" });
    expect(document.body.dataset["space"]).toBe("work");
    expect(document.body.dataset["accent"]).toBe("orange");
    useShellStore.getState().setSpaceTone(true);
    applier.sync({ theme: "dark", space: "entertain", accent: "orange" });
    expect(document.body.dataset["space"]).toBe("entertain");
  });
});

describe("applyShellDocument（ShellLayout 的无 bootstrap 同步）", () => {
  it("按壳态写 html.dark / data-space / data-accent；spaceTone 关闭时 data-space 恒为 work", () => {
    applyShellDocument({ theme: "dark", space: "entertain", accent: "cyan", spaceTone: true });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.body.dataset["space"]).toBe("entertain");
    expect(document.body.dataset["accent"]).toBe("cyan");
    applyShellDocument({ theme: "light", space: "entertain", accent: "green", spaceTone: false });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.body.dataset["space"]).toBe("work");
    expect(document.documentElement.dataset["space"]).toBe("work");
    expect(document.body.dataset["accent"]).toBe("green");
  });
});
