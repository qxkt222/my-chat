// src/shell/keymap.test.ts — 快捷键表（FC-14）：旧 8 条冻结 + 壳键 + 用户覆盖 + 可编辑元素规则。
import { describe, expect, it } from "vitest";
import {
  DEFAULT_KEYBINDINGS,
  PANEL_SHORTCUTS,
  SHELL_KEYBINDINGS,
  editKeymapOverride,
  effectiveBindings,
  eventToCombo,
  findKeymapConflicts,
  isEditableTarget,
  isValidCombo,
  normalizeCombo,
  resolveKeyAction,
  type KeyEventLike,
} from "./keymap";
import {
  currentKeymap,
  currentKeymapConflicts,
  resetAllKeymapOverrides,
  resetKeymapBinding,
  setKeymapBinding,
} from "./keymapActions";
import {
  accentFromHue,
  loadKeymapOverrides,
  loadShellPrefs,
  readSpaceTonePref,
  saveKeymapOverrides,
  saveShellPref,
} from "./prefs";

function key(k: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  return { key: k, ctrlKey: false, altKey: false, shiftKey: false, ...mods };
}

function memoryStorage(init: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(init));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    dump: () => Object.fromEntries(data),
  };
}

describe("keymap 规范化", () => {
  it("normalizeCombo：修饰键顺序 Ctrl→Alt→Shift→Meta；单字符大写；符号键保留", () => {
    expect(normalizeCombo("shift+ctrl+k")).toBe("Ctrl+Shift+K");
    expect(normalizeCombo("Ctrl+,")).toBe("Ctrl+,");
    expect(normalizeCombo("Ctrl+\\")).toBe("Ctrl+\\");
    expect(normalizeCombo("alt+1")).toBe("Alt+1");
    expect(normalizeCombo("ctrl+alt+9")).toBe("Ctrl+Alt+9");
    expect(normalizeCombo("")).toBe("");
  });

  it("eventToCombo 与键表拼写一致", () => {
    expect(eventToCombo(key("k", { ctrlKey: true }))).toBe("Ctrl+K");
    expect(eventToCombo(key("F", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+F");
    expect(eventToCombo(key("L", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+L");
    expect(eventToCombo(key("\\", { ctrlKey: true }))).toBe("Ctrl+\\");
    expect(eventToCombo(key(",", { ctrlKey: true }))).toBe("Ctrl+,");
    expect(eventToCombo(key("1", { altKey: true }))).toBe("Alt+1");
    expect(eventToCombo(key("Escape"))).toBe("escape");
  });

  it("PANEL_SHORTCUTS 冻结 8 条：Ctrl+1..7 + Ctrl+,", () => {
    expect(PANEL_SHORTCUTS).toEqual({
      chat: "Ctrl+1",
      team: "Ctrl+2",
      translate: "Ctrl+3",
      draw: "Ctrl+4",
      roleplay: "Ctrl+5",
      simulate: "Ctrl+6",
      models: "Ctrl+7",
      settings: "Ctrl+,",
    });
  });

  it("DEFAULT_KEYBINDINGS：8 面板键 + 壳键（含 Ctrl+K 命令面板、Ctrl+Alt+1..9 固定项），组合唯一", () => {
    const combos = DEFAULT_KEYBINDINGS.map((b) => b.keys);
    expect(new Set(combos).size).toBe(combos.length);
    const ids = DEFAULT_KEYBINDINGS.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(SHELL_KEYBINDINGS.map((b) => [b.id, b.keys])).toEqual([
      ["overlay.close", "escape"],
      ["palette.open", "Ctrl+K"],
      ["search.open", "Ctrl+Shift+F"],
      ["space.work", "Alt+1"],
      ["space.entertain", "Alt+2"],
      ["sidebar.toggle", "Ctrl+B"],
      ["inspector.toggle", "Ctrl+\\"],
      ["theme.toggle", "Ctrl+Shift+L"],
      ["panel.new", "Ctrl+N"],
      ...Array.from({ length: 9 }, (_, i) => [`pinned.${i + 1}`, `Ctrl+Alt+${i + 1}`]),
    ]);
    expect(DEFAULT_KEYBINDINGS.filter((b) => b.action === "panel.navigate")).toHaveLength(8);
    // 新 8 面板默认不占全局键
    for (const id of ["notes", "todo", "code", "rss", "music", "video", "gallery", "companion"]) {
      expect(DEFAULT_KEYBINDINGS.some((b) => b.panelId === id)).toBe(false);
    }
  });
});

describe("resolveKeyAction", () => {
  it("旧 8 条 → panel.navigate 对应面板", () => {
    const cases: [KeyEventLike, string][] = [
      [key("1", { ctrlKey: true }), "chat"],
      [key("2", { ctrlKey: true }), "team"],
      [key("3", { ctrlKey: true }), "translate"],
      [key("4", { ctrlKey: true }), "draw"],
      [key("5", { ctrlKey: true }), "roleplay"],
      [key("6", { ctrlKey: true }), "simulate"],
      [key("7", { ctrlKey: true }), "models"],
      [key(",", { ctrlKey: true }), "settings"],
    ];
    for (const [event, panelId] of cases) {
      const hit = resolveKeyAction(event);
      expect(hit?.action).toBe("panel.navigate");
      expect(hit?.panelId).toBe(panelId);
    }
  });

  it("壳键：Ctrl+K / Ctrl+Shift+F / Alt+1/2 / Ctrl+B / Ctrl+N / Ctrl+\\ / Ctrl+Shift+L / Ctrl+Alt+1..9", () => {
    expect(resolveKeyAction(key("k", { ctrlKey: true }))?.action).toBe("palette.open");
    expect(resolveKeyAction(key("F", { ctrlKey: true, shiftKey: true }))?.action).toBe(
      "search.open"
    );
    expect(resolveKeyAction(key("1", { altKey: true }))?.action).toBe("space.work");
    expect(resolveKeyAction(key("2", { altKey: true }))?.action).toBe("space.entertain");
    expect(resolveKeyAction(key("b", { ctrlKey: true }))?.action).toBe("sidebar.toggle");
    expect(resolveKeyAction(key("n", { ctrlKey: true }))?.action).toBe("panel.new");
    expect(resolveKeyAction(key("\\", { ctrlKey: true }))?.action).toBe("inspector.toggle");
    expect(resolveKeyAction(key("L", { ctrlKey: true, shiftKey: true }))?.action).toBe(
      "theme.toggle"
    );
    const pinned = resolveKeyAction(key("3", { ctrlKey: true, altKey: true }));
    expect(pinned?.action).toBe("pinned.navigate");
    expect(pinned?.slot).toBe(3);
  });

  it("未命中 / Esc / 输入法组合 / 重复按键 → null", () => {
    expect(resolveKeyAction(key("z", { ctrlKey: true }))).toBeNull();
    expect(resolveKeyAction(key("1"))).toBeNull();
    expect(resolveKeyAction(key("Escape"))).toBeNull();
    expect(resolveKeyAction(key("k", { ctrlKey: true, isComposing: true }))).toBeNull();
    expect(resolveKeyAction(key("k", { ctrlKey: true, repeat: true }))).toBeNull();
  });

  it("可编辑元素：有 Ctrl/Alt/Meta 的组合放行，无命令修饰键的面板单键不触发", () => {
    const input = { tagName: "INPUT", isContentEditable: false };
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: false })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(resolveKeyAction(key("1", { ctrlKey: true }), { target: input })?.panelId).toBe("chat");
    expect(resolveKeyAction(key("k", { ctrlKey: true }), { target: input })?.action).toBe(
      "palette.open"
    );
    // 可编辑元素内无命令修饰键的组合不命中任何绑定（键表本身也都带 Ctrl/Alt）
    expect(resolveKeyAction(key("b"), { target: input })).toBeNull();
  });

  it("用户覆盖：改键生效、空串解绑、无效覆盖不影响其他键", () => {
    const overrides = { "palette.open": "Ctrl+P", "panel.chat": "", "panel.team": "Ctrl+Shift+2" };
    expect(resolveKeyAction(key("k", { ctrlKey: true }), { overrides })).toBeNull();
    expect(resolveKeyAction(key("p", { ctrlKey: true }), { overrides })?.action).toBe(
      "palette.open"
    );
    expect(resolveKeyAction(key("1", { ctrlKey: true }), { overrides })).toBeNull();
    const team = resolveKeyAction(key("2", { ctrlKey: true, shiftKey: true }), { overrides });
    expect(team?.action).toBe("panel.navigate");
    expect(team?.panelId).toBe("team");
    // 未覆盖的键保持默认
    expect(resolveKeyAction(key("3", { ctrlKey: true }), { overrides })?.panelId).toBe("translate");
    expect(effectiveBindings(overrides).some((b) => b.id === "panel.chat")).toBe(false);
  });
});

describe("prefs（旧 localStorage 键兼容读）", () => {
  it("accentHue → 强调色预设（蓝/青/紫/橙/绿）", () => {
    expect(accentFromHue(207)).toBe("cyan"); // 190..215 青（蓝青边界按 160..215）
    expect(accentFromHue(220)).toBe("blue");
    expect(accentFromHue(320)).toBe("purple");
    expect(accentFromHue(10)).toBe("orange");
    expect(accentFromHue(100)).toBe("green");
    expect(accentFromHue(null)).toBe("blue");
  });

  it("loadShellPrefs：读取旧 theme/accentHue/locale/sidebar_collapsed 与 mc_shell_* 扩展键", () => {
    const storage = memoryStorage({
      theme: "dark",
      accentHue: "260",
      locale: "en",
      sidebar_collapsed: "1",
      mc_shell_pinned: '["chat","notes",3]',
      mc_shell_recent: "not json",
    });
    expect(loadShellPrefs(storage)).toEqual({
      theme: "dark",
      accent: "blue",
      locale: "en",
      sidebarCollapsed: true,
      pinned: ["chat", "notes"],
      recent: [],
      spaceTone: true,
    });
    expect(loadShellPrefs(memoryStorage({ accent: "purple", theme: "bogus" }))).toMatchObject({
      theme: "system",
      accent: "purple",
      locale: "zh",
    });
    expect(loadShellPrefs(null)).toEqual({
      theme: "system",
      accent: "blue",
      locale: "zh",
      sidebarCollapsed: false,
      pinned: [],
      recent: [],
      spaceTone: true,
    });
  });

  it("saveShellPref 写回对应键；loadKeymapOverrides 只接受字符串值", () => {
    const storage = memoryStorage();
    saveShellPref("theme", "light", storage);
    saveShellPref(
      "keymap",
      JSON.stringify({ "palette.open": "Ctrl+P", bad: 1, nope: null }),
      storage
    );
    expect(storage.dump()["theme"]).toBe("light");
    expect(loadKeymapOverrides(storage)).toEqual({ "palette.open": "Ctrl+P" });
    expect(loadKeymapOverrides(memoryStorage({ mc_shell_keymap: "[]" }))).toEqual({});
    expect(loadKeymapOverrides(memoryStorage({ mc_shell_keymap: "{bad" }))).toEqual({});
  });
});

describe("W7-A：快捷键覆盖校验 / 规范键名 mychat_shell.keymap / 冲突检测", () => {
  it("isValidCombo：必须带 Ctrl/Alt/Meta 或为 F1..F12；拒绝纯修饰键与空主键", () => {
    expect(isValidCombo("Ctrl+P")).toBe(true);
    expect(isValidCombo("alt+shift+2")).toBe(true);
    expect(isValidCombo("F5")).toBe(true);
    expect(isValidCombo("f12")).toBe(true);
    expect(isValidCombo("Ctrl++")).toBe(true);
    expect(isValidCombo("")).toBe(false);
    expect(isValidCombo("K")).toBe(false);
    expect(isValidCombo("Shift+K")).toBe(false);
    expect(isValidCombo("Ctrl+Shift")).toBe(false);
    expect(isValidCombo("F13")).toBe(false);
  });

  it("findKeymapConflicts：默认表 0 冲突；自定义撞车被发现", () => {
    expect(findKeymapConflicts({})).toEqual([]);
    const conflicts = findKeymapConflicts({ "palette.open": "Ctrl+1" });
    expect(conflicts).toEqual([{ keys: "Ctrl+1", ids: ["panel.chat", "palette.open"] }]);
  });

  it("editKeymapOverride：改键 / 解绑 / 非法组合拒绝 / 撞车拒绝 / 未知绑定拒绝", () => {
    const ok = editKeymapOverride({}, "palette.open", "ctrl+p");
    expect(ok.ok).toBe(true);
    expect(ok.overrides).toEqual({ "palette.open": "Ctrl+P" });
    // 用新表解析：Ctrl+P 命中、Ctrl+K 不再命中
    expect(resolveKeyAction(key("p", { ctrlKey: true }), { overrides: ok.overrides })?.action).toBe(
      "palette.open"
    );
    expect(resolveKeyAction(key("k", { ctrlKey: true }), { overrides: ok.overrides })).toBeNull();

    const unbind = editKeymapOverride({}, "panel.chat", "");
    expect(unbind.ok).toBe(true);
    expect(effectiveBindings(unbind.overrides).some((b) => b.id === "panel.chat")).toBe(false);

    const bad = editKeymapOverride({}, "palette.open", "k");
    expect(bad).toMatchObject({ ok: false, error: "invalid-combo" });
    expect(bad.overrides).toEqual({});

    const conflict = editKeymapOverride({}, "palette.open", "Ctrl+1");
    expect(conflict).toMatchObject({ ok: false, error: "conflict", conflictWith: ["panel.chat"] });
    expect(conflict.overrides).toEqual({});

    const unknown = editKeymapOverride({}, "no.such.binding", "Ctrl+P");
    expect(unknown).toMatchObject({ ok: false, error: "unknown-binding" });

    // 把撞车的原绑定解绑后可改到同一组合
    const freed = editKeymapOverride({ "panel.chat": "" }, "palette.open", "Ctrl+1");
    expect(freed.ok).toBe(true);
    expect(
      resolveKeyAction(key("1", { ctrlKey: true }), { overrides: freed.overrides })?.action
    ).toBe("palette.open");
  });

  it("loadKeymapOverrides：规范键 mychat_shell.keymap 优先；旧 mc_shell_keymap 兜底；saveKeymapOverrides 只写规范键", () => {
    const storage = memoryStorage({
      "mychat_shell.keymap": JSON.stringify({ "theme.toggle": "Ctrl+T" }),
      mc_shell_keymap: JSON.stringify({ "palette.open": "Ctrl+P" }),
    });
    expect(loadKeymapOverrides(storage)).toEqual({ "theme.toggle": "Ctrl+T" });

    const legacyOnly = memoryStorage({
      mc_shell_keymap: JSON.stringify({ "palette.open": "Ctrl+P" }),
    });
    expect(loadKeymapOverrides(legacyOnly)).toEqual({ "palette.open": "Ctrl+P" });

    const fresh = memoryStorage();
    saveKeymapOverrides({ "palette.open": "Ctrl+P" }, fresh);
    expect(fresh.dump()["mychat_shell.keymap"]).toBe('{"palette.open":"Ctrl+P"}');
    expect(fresh.dump()["mc_shell_keymap"]).toBeUndefined();
    expect(loadKeymapOverrides(fresh)).toEqual({ "palette.open": "Ctrl+P" });

    // 规范键为空对象时不再回退旧键（用户已显式重置）
    const explicitEmpty = memoryStorage({
      "mychat_shell.keymap": "{}",
      mc_shell_keymap: JSON.stringify({ "palette.open": "Ctrl+P" }),
    });
    expect(loadKeymapOverrides(explicitEmpty)).toEqual({});
  });

  it("keymapActions：setKeymapBinding 校验并落盘；resetKeymapBinding / resetAllKeymapOverrides 恢复默认", () => {
    const storage = memoryStorage();
    const ok = setKeymapBinding("theme.toggle", "Ctrl+Shift+T", storage);
    expect(ok.ok).toBe(true);
    expect(loadKeymapOverrides(storage)).toEqual({ "theme.toggle": "Ctrl+Shift+T" });
    expect(currentKeymap(storage).find((b) => b.id === "theme.toggle")?.keys).toBe("Ctrl+Shift+T");

    const dup = setKeymapBinding("sidebar.toggle", "Ctrl+Shift+T", storage);
    expect(dup).toMatchObject({ ok: false, error: "conflict", conflictWith: ["theme.toggle"] });
    expect(loadKeymapOverrides(storage)).toEqual({ "theme.toggle": "Ctrl+Shift+T" });

    resetKeymapBinding("theme.toggle", storage);
    expect(loadKeymapOverrides(storage)).toEqual({});
    expect(currentKeymap(storage).find((b) => b.id === "theme.toggle")?.keys).toBe("Ctrl+Shift+L");

    setKeymapBinding("palette.open", "Ctrl+P", storage);
    expect(currentKeymapConflicts(storage)).toEqual([]);
    resetAllKeymapOverrides(storage);
    expect(loadKeymapOverrides(storage)).toEqual({});
  });

  it("readSpaceTonePref：未设置 → null；0/false → false；1/true → true", () => {
    expect(readSpaceTonePref(memoryStorage())).toBeNull();
    expect(readSpaceTonePref(memoryStorage({ mc_shell_space_tone: "0" }))).toBe(false);
    expect(readSpaceTonePref(memoryStorage({ mc_shell_space_tone: "false" }))).toBe(false);
    expect(readSpaceTonePref(memoryStorage({ mc_shell_space_tone: "1" }))).toBe(true);
    expect(readSpaceTonePref(null)).toBeNull();
  });
});
