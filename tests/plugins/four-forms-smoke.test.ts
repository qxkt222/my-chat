// @vitest-environment jsdom
// tests/plugins/four-forms-smoke.test.ts — W8-H「四形态冒烟」汇总（合成包 tests/fixtures/plugins）：
//   ① v3 UI 半：夹具 v3-ui-notes.mychat3.zip → 解包校验 → 沙箱 iframe(postMessage 桩) 内调用白名单 ns 放行、
//      未声明 ns 被拒并记 audit；
//   ② v3 Host 半：夹具 v3-host-kv.mychat3.zip 含 host/（package.json + cordis.patch.yml + 入口）→ 高风险确认样本
//      （内核侧「安装→overlay 行→重启→新工具可列」只读复用 kernel-tests/w6-plugins-market.test.mjs，不重做内核；
//       前端侧在此钉住 Host 半识别 / confirmHost / setHostEnabled wire 形状）；
//   ③ v2 .mychat-plugin：夹具 v2-hello-panel.mychat-plugin → 导入（lib/zip 限额）→ 启用（真实夹具入口源码）→
//      面板定义出现 → ctx.storage 读写 localStorage；
//   ④ .mychat-game：夹具 game-sample.mychat-game → 导入 → 可玩（mount(container, api)）；
//   ⑤ legacy v1：内置 8 个映射表（id ↔ slash 命令 ↔ 新能力落点）+ 解释器运行。
// 另：需要真内核/真窗口的部分（Host 半真装配、WebView2 iframe 渲染）不在本文件，见报告「未验证」。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { unzip } from "@/lib/zip";
import { createMockKernel } from "@/test/mockKernel";
import { createMockHost } from "@/test/mockHost";
import { validateV3Manifest } from "@/plugins/v3/manifest";
import { describePermissionRisks, risksByTier } from "@/plugins/v3/permissions";
import { V3SandboxHost, type SandboxFrameFactory } from "@/plugins/v3/sandbox";
import { createAuditTrail } from "@/plugins/v3/audit";
import { V3_PROTOCOL, makeRpcRequest } from "@/plugins/v3/protocol";
import { importUserPluginArchive } from "@/plugins/v2/archive";
import { V2PluginHost } from "@/plugins/v2/runtime";
import type { StorageLike, UserPluginModule } from "@/plugins/v2/types";
import { importGameArchive, listUserGames } from "@/plugins/game/compat";
import { loadUserGameModule } from "@/games/user-games";
import {
  LEGACY_BUILTIN_COMMANDS,
  builtinLegacyIds,
  createBuiltinLegacyPlugins,
  createDefaultLegacyBridge,
} from "@/legacy-plugins/builtin";
import { LegacyPluginHost } from "@/legacy-plugins/pipeline";
import type { LegacyCapabilityBridge } from "@/legacy-plugins/types";

const FIXTURES = path.resolve(__dirname, "../fixtures/plugins");
const FILES_ROOT = "C:/mock/com.my-chat/v6/files";

function bytesOf(rel: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(FIXTURES, rel)));
}

function textOf(rel: string): string {
  return readFileSync(path.join(FIXTURES, rel), "utf8");
}

function memoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map),
  };
}

describe("四形态冒烟：① v3 UI 半（iframe postMessage 桩）", () => {
  it("夹具 zip 解包 → v3 manifest 合法 → 白名单 kernel:notes.read 放行；未声明 ns 被拒并记 audit", async () => {
    const zip = bytesOf("zips/v3-ui-notes.mychat3.zip");
    const files = await unzip(zip);
    const names = [...files.keys()].sort();
    expect(names).toEqual(["plugin.json", "ui/index.js"]);
    const manifestRaw: unknown = JSON.parse(new TextDecoder().decode(files.get("plugin.json")));
    const validation = validateV3Manifest(manifestRaw, { files: names });
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const manifest = validation.manifest;
    expect(manifest.permissions).toEqual(["kernel:notes.read", "storage:kv", "ui:notify"]);
    expect(textOf("v3-ui-notes/ui/index.js")).toContain('props.kernel.rpc("notes", "list", {})');

    // 沙箱宿主 + postMessage 桩
    const k = createMockKernel();
    k.handle("notes", "list", () => ({ notes: [{ id: "note-welcome" }], total: 1 }));
    k.handle("plugins", "kvSet", () => ({ bytes: 16, quota: 1048576 }));
    const frames: Array<{
      postMessage(m: unknown): void;
      remove(): void;
      posted: unknown[];
      emit(d: unknown): void;
    }> = [];
    const frameFactory: SandboxFrameFactory = {
      create(opts, onMessage) {
        const frame = {
          opts,
          posted: [] as unknown[],
          postMessage(message: unknown) {
            frame.posted.push(message);
          },
          remove() {},
          emit(data: unknown) {
            onMessage(data);
          },
        };
        frames.push(frame);
        return frame;
      },
    };
    const audit = createAuditTrail();
    const host = new V3SandboxHost({ kernel: k.client, frameFactory, audit });
    const session = host.mount(
      { id: manifest.id, manifest, entry: manifest.ui?.entry ?? "ui/index.js" },
      document.createElement("div"),
      { panelId: "notes-reader-panel" }
    );
    const frame = frames[0];
    expect(frame).toBeDefined();
    if (frame === undefined) return;
    // 白名单内：notes/list（只读）放行
    frame.emit(makeRpcRequest("c1", "notes", "list", {}));
    // 未声明：providers/listRoutes 被拒
    frame.emit(makeRpcRequest("c2", "providers", "listRoutes", {}));
    // 只读令牌越权写：notes/create 被拒
    frame.emit(makeRpcRequest("c3", "notes", "create", { input: { title: "x" } }));
    // 夹具面板的 storage.set → plugins/kvSet（wire: {id,key,value}）
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "storage",
      callId: "c4",
      op: "set",
      key: "lastCount",
      value: "1",
    });
    frame.emit({
      __mychat: V3_PROTOCOL,
      type: "ready",
      contributions: { panels: ["notes-reader-panel"], settingsPages: [], commands: [] },
    });
    await session.ready;
    await new Promise((r) => setTimeout(r, 10));

    const resultOf = (callId: string): Record<string, unknown> | undefined =>
      frame.posted
        .map((m) => m as Record<string, unknown>)
        .reverse()
        .find((m) => m["type"] === "result" && m["callId"] === callId);
    expect(resultOf("c1")?.["ok"]).toBe(true);
    expect(resultOf("c1")?.["value"]).toEqual({ notes: [{ id: "note-welcome" }], total: 1 });
    expect(resultOf("c2")?.["ok"]).toBe(false);
    expect((resultOf("c2")?.["error"] as Record<string, unknown>)["code"]).toBe(
      "permission/denied"
    );
    expect(resultOf("c3")?.["ok"]).toBe(false);
    expect(resultOf("c4")?.["ok"]).toBe(true);
    expect(k.calls.some((c) => c.ns === "providers")).toBe(false);
    expect(k.calls.some((c) => c.ns === "notes" && c.method === "create")).toBe(false);
    expect(k.calls.find((c) => c.ns === "plugins" && c.method === "kvSet")?.args).toEqual({
      id: "com.example.notes-reader",
      key: "lastCount",
      value: "1",
    });
    const denials = audit.list({ action: "permission-deny" });
    expect(denials.map((d) => d.detail?.["ns"])).toEqual(["notes", "providers"]);
    expect(
      denials.every((d) => d.pluginId === "com.example.notes-reader" && d.actor === "system")
    ).toBe(true);
  });
});

describe("四形态冒烟：② v3 Host 半（前端侧；内核侧只读复用 kernel-tests/w6-plugins-market）", () => {
  it("夹具 zip 含 host/；Host 半 manifest 合法且为高风险（host.bundle + host:<perm>）；confirmHost 强制", async () => {
    const zip = bytesOf("zips/v3-host-kv.mychat3.zip");
    const files = await unzip(zip);
    const names = [...files.keys()].sort();
    expect(names).toEqual([
      "host/cordis.patch.yml",
      "host/lib/index.js",
      "host/package.json",
      "plugin.json",
      "ui/index.js",
    ]);
    const validation = validateV3Manifest(
      JSON.parse(new TextDecoder().decode(files.get("plugin.json"))),
      { files: names }
    );
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const manifest = validation.manifest;
    expect(manifest.host).toEqual({
      bundle: "host",
      permissions: ["storage:domain", "tools:register"],
    });
    const risks = describePermissionRisks({
      permissions: manifest.permissions,
      host: manifest.host,
    });
    expect(risksByTier(risks).high).toEqual([
      "host.bundle",
      "host:storage:domain",
      "host:tools:register",
    ]);
    // host/package.json 是 DSH cordis bundle（引擎/入口规则；内核侧 validateHostPackageJson 同一口径）
    const pkg = JSON.parse(new TextDecoder().decode(files.get("host/package.json"))) as Record<
      string,
      unknown
    >;
    expect(pkg["dsh"]).toEqual({ manifestVersion: 1, bundle: { patch: "./cordis.patch.yml" } });
    expect(pkg["main"]).toBe("lib/index.js");
    expect(new TextDecoder().decode(files.get("host/cordis.patch.yml"))).toContain(
      "id: host-kv-probe"
    );

    // 前端侧内核契约：不带 confirmHost:true 的安装被内核拒绝（plugins/host-confirmation-required）→ 面板必须带 confirmHost
    const k = createMockKernel();
    k.handle("plugins", "installFromZip", (args) => {
      const input = args["input"] as Record<string, unknown>;
      if (input["confirmHost"] !== true) {
        throw Object.assign(new Error("含 Host 半需要确认"), {
          code: "plugins/host-confirmation-required",
        });
      }
      return { id: "com.example.host-kv", format: "v3", restartRequired: true };
    });
    k.handle("plugins", "setHostEnabled", (args) => ({
      id: args["id"],
      format: "v3",
      host: {
        present: true,
        enabled: args["enabled"] === true,
        permissions: ["storage:domain", "tools:register"],
      },
      restartRequired: true,
    }));
    await expect(
      k.client.rpc("plugins", "installFromZip", { input: { zipBase64: "AA==" } })
    ).rejects.toMatchObject({ code: "plugins/host-confirmation-required" });
    const installed = await k.client.rpc<Record<string, unknown>>("plugins", "installFromZip", {
      input: { zipBase64: "AA==", confirmHost: true },
    });
    expect(installed["restartRequired"]).toBe(true);
    const toggled = await k.client.rpc<Record<string, unknown>>("plugins", "setHostEnabled", {
      id: "com.example.host-kv",
      enabled: false,
    });
    expect(toggled["restartRequired"]).toBe(true);
    expect(k.calls.filter((c) => c.method === "setHostEnabled")[0]?.args).toEqual({
      id: "com.example.host-kv",
      enabled: false,
    });
  });
});

describe("四形态冒烟：③ v2 .mychat-plugin（导入 → 启用 → 面板出现 → ctx.storage 读写 localStorage）", () => {
  it("夹具 zip 导入落盘 → 真实夹具入口源码激活 → panelDefs 出现 → localStorage 同名键读写", async () => {
    const zip = bytesOf("zips/v2-hello-panel.mychat-plugin");
    const host = createMockHost();
    host.setFile("/picked/v2-hello-panel.mychat-plugin", zip);
    const imported = await importUserPluginArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/v2-hello-panel.mychat-plugin"
    );
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    // 用夹具真实入口源码（ESM 导出改写为函数包裹；等价于生产 Blob URL import）
    const entrySrc = readFileSync(path.join(FIXTURES, "v2-hello-panel/index.js"), "utf8");
    const wrapped = entrySrc
      .replace(/export\s+function\s+loadPanel/, "function loadPanel")
      .replace(/export\s+const\s+commands/, "const commands")
      .replace(/export\s+async\s+function\s+activate/, "async function activate")
      .concat("\nreturn { loadPanel, commands, activate };");
    const fakeReact = {
      createElement: (type: string, props: unknown, ...children: unknown[]) => ({
        type,
        props,
        children,
      }),
    };
    const fakeWindow = {
      __MYCHAT_PLUGIN_RUNTIME__: { React: fakeReact, h: fakeReact.createElement },
    };
    // 夹具源码在测试内求值：显式类型断言包装，避免把 Function 当作 any 调用。
    const evalFixture = new Function("window", wrapped) as (win: typeof fakeWindow) => unknown;
    const fixtureModule = evalFixture(fakeWindow) as UserPluginModule;

    const storage = memoryStorage();
    const settingsWrites: Array<[string, string]> = [];
    const notified: string[] = [];
    const globalRuntimes: unknown[] = [];
    const v2 = new V2PluginHost({
      fs: host.host.fs,
      pluginsDir: `${FILES_ROOT}/plugins`,
      storage,
      installRuntimeGlobal: (rt) => globalRuntimes.push(rt),
      loadModule: async () => fixtureModule,
      hostDeps: {
        notify: (m) => notified.push(m),
        settings: {
          get: async () => "",
          set: async (key, value) => {
            settingsWrites.push([key, value]);
          },
        },
      },
    });
    await v2.scan();
    expect(v2.isEnabled("com.example.hello-panel")).toBe(false);
    const enabled = await v2.enable("com.example.hello-panel");
    expect(enabled.ok).toBe(true);
    // 任意激活前 ctx.storage 读写 localStorage 同名键（R16）
    expect(storage.getItem("app_plugin_storage_v1:com.example.hello-panel:lastNote")).toBe(
      "hello from v2 fixture"
    );
    expect(storage.getItem("app_plugin_storage_v1:com.example.hello-panel:activations")).toBe("1");
    // ctx.settings → kernel presets 适配器（键 plugin_setting:<id>:<key>）
    expect(settingsWrites).toEqual([["plugin_setting:com.example.hello-panel:greeting", "hi"]]);
    expect(notified).toEqual(["Hello Panel activated"]);
    // 面板出现：v2ToV3 面板定义
    const defs = v2.panelDefs();
    expect(defs.map((d) => d.id)).toEqual(["hello-panel"]);
    expect(defs[0]?.group).toBe("tools");
    expect(defs[0]?.capabilities).toEqual([
      "ui:notify",
      "ui:navigate",
      "storage:kv",
      "settings:kv",
    ]);
    // 入口 loadPanel 返回组件（用 runtime.h 产出元素）
    const record = v2.get("com.example.hello-panel");
    const loaded = await record?.loadPanel?.();
    const Component = loaded?.default as unknown as (props: { title?: string }) => unknown;
    const el = Component({ title: "Hi" }) as { type: string; props: Record<string, unknown> };
    expect(el.type).toBe("div");
    expect(el.props["data-hello"]).toBe("1");
    // commands 从入口导出过滤
    expect(record?.commands?.map((c) => c.id)).toEqual(["greet"]);
  });
});

describe("四形态冒烟：④ .mychat-game（导入 → 可玩）", () => {
  it("夹具 zip 导入 → 列表 → mount(container, api) 可交互（recordScore/saveState）", async () => {
    const zip = bytesOf("zips/game-sample.mychat-game");
    const host = createMockHost();
    host.setFile("/picked/game-sample.mychat-game", zip);
    const imported = await importGameArchive(
      host.host.fs,
      FILES_ROOT,
      "/picked/game-sample.mychat-game",
      ["snake"]
    );
    expect(imported).toEqual({ ok: true, id: "fixture-dodge" });
    const listed = await listUserGames(host.host.fs, FILES_ROOT, ["snake"]);
    expect(listed.errors).toEqual([]);
    expect(listed.games.map((g) => g.meta.id)).toEqual(["fixture-dodge"]);
    const entryPath = listed.games[0]?.entryPath ?? "";
    const src = await host.host.fs.readText(entryPath);
    const urlApi = URL as unknown as {
      createObjectURL?: (b: Blob) => string;
      revokeObjectURL?: (u: string) => void;
    };
    const prevCreate = urlApi.createObjectURL;
    const prevRevoke = urlApi.revokeObjectURL;
    urlApi.createObjectURL = () => "blob:game";
    urlApi.revokeObjectURL = () => undefined;
    try {
      const mod = await loadUserGameModule(host.host.fs, entryPath, async () => {
        const body = `${src.replace(/export\s+function\s+mount/, "function mount")}\nreturn { mount };`;
        const evaluate = new Function(body) as () => unknown;
        return evaluate();
      });
      const container = document.createElement("div");
      const events: string[] = [];
      const cleanup = mod.mount(container, {
        recordScore: (n: number) => {
          events.push(`score:${n}`);
          return true;
        },
        saveState: (s: unknown) => events.push(`save:${JSON.stringify(s)}`),
        loadState: () => null,
        clearSave: () => undefined,
        actionOf: () => null,
        keyList: () => [],
        exit: () => events.push("exit"),
      });
      const btn = container.querySelector("button");
      expect(btn?.textContent).toBe("dodge");
      btn?.click();
      expect(events).toEqual(["score:1", 'save:{"score":1}']);
      if (typeof cleanup === "function") cleanup();
    } finally {
      urlApi.createObjectURL = prevCreate;
      urlApi.revokeObjectURL = prevRevoke;
    }
  });
});

describe("四形态冒烟：⑤ legacy v1 内置 8 个映射表 + 解释器运行", () => {
  const EXPECTED_MAP: ReadonlyArray<{ id: string; command: string | null; target: string }> = [
    {
      id: "builtin-translator",
      command: "translate",
      target: "kernel translate/translate（targetLang en|zh）",
    },
    {
      id: "builtin-code-reviewer",
      command: null,
      target: "beforeSend 纯规则保留（可迁 scripts chat.beforeSend）",
    },
    {
      id: "builtin-prompt-templates",
      command: "prompts/prompt",
      target: "内置模板常量（可迁 presets / scripts command）",
    },
    { id: "builtin-web-search", command: "search", target: "kernel searchWeb/search" },
    {
      id: "builtin-summarizer",
      command: "summarize",
      target: "辅助模型 notes/aiAction{action:'summarize'}",
    },
    {
      id: "builtin-voice-input",
      command: "voice",
      target: "降级提示（companion / runtimes/voiceTranscribe）",
    },
    {
      id: "builtin-image-gen",
      command: "image",
      target: "kernel media/imageGenerate（产物入 gallery）",
    },
    {
      id: "builtin-tts",
      command: "speak",
      target: "host.voice.ttsSpeak（SAPI）/ runtimes/ttsSpeak",
    },
  ];

  it("8 个内置 id 与 slash 命令一一对应映射表", () => {
    const plugins = createBuiltinLegacyPlugins();
    expect(plugins.map((p) => p.manifest.id)).toEqual(EXPECTED_MAP.map((m) => m.id));
    expect(builtinLegacyIds()).toEqual(EXPECTED_MAP.map((m) => m.id));
    const cmdByPlugin = new Map<string, string[]>();
    for (const p of plugins)
      cmdByPlugin.set(
        p.manifest.id,
        (p.commands ?? []).map((c) => c.cmd)
      );
    for (const row of EXPECTED_MAP) {
      expect(cmdByPlugin.get(row.id), row.id).toEqual(
        row.command === null ? [] : row.command.split("/")
      );
      expect(row.target.length).toBeGreaterThan(3);
    }
    expect(LEGACY_BUILTIN_COMMANDS.map((c) => c.cmd)).toEqual([
      "translate",
      "search",
      "prompts",
      "prompt",
      "summarize",
      "image",
      "speak",
      "voice",
    ]);
  });

  it("解释器运行：启用 builtin-translator（默认能力桥 → kernel translate/translate）产出译文", async () => {
    const k = createMockKernel();
    k.handle("translate", "translate", (args) => {
      const request = args["request"] as { text: string; targetLang: string };
      return {
        text: request.targetLang === "en" ? "Hello" : "你好",
        engine: "google",
        targetLang: request.targetLang,
      };
    });
    const bridge: LegacyCapabilityBridge = createDefaultLegacyBridge({ kernel: k.client });
    const host = new LegacyPluginHost({
      bridge,
      storage: memoryStorage(),
      getConversationMessages: () => [{ role: "assistant", content: "你好" }],
    });
    host.setEnabled("builtin-translator", true);
    const out = await host.executeCommand("translate", "");
    expect(out).toBe("**译文(English)**\nHello");
    expect(k.calls.find((c) => c.ns === "translate")?.args).toEqual({
      request: { text: "你好", targetLang: "en" },
    });
    expect(host.slashCommands().map((s) => s.cmd)).toEqual(["translate"]);
  });
});
