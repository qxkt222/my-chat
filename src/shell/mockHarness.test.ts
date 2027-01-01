// src/shell/mockHarness.test.ts — src/test/mockKernel.ts + mockHost.ts 自测（W7-A 初版）。
import { describe, expect, it } from "vitest";
import { createMockHost } from "@/test/mockHost";
import {
  createMockKernel,
  createMockServices,
  createStubRegistry,
  MOCK_KERNEL_VERSION,
} from "@/test/mockKernel";
import { narrowHostApi } from "@/host/narrow";
import { HOST_ERROR_CODES } from "@/host/tauri";
import { KERNEL_LOCAL_CODES } from "@/kernel/types";

describe("mockHost（内存宿主桥）", () => {
  it("fs：写/读文本与字节、list、stat、rename、remove 子树", async () => {
    const mock = createMockHost({
      files: { "C:/mock/com.my-chat/v6/files/games/save.json": '{"score":1}' },
    });
    const fs = mock.host.fs;
    expect(await fs.dataRoot()).toBe("C:/mock/com.my-chat/v6");
    expect(await fs.filesRoot()).toBe("C:/mock/com.my-chat/v6/files");
    expect(await fs.readText("C:\\mock\\com.my-chat\\v6\\files\\games\\save.json")).toBe(
      '{"score":1}'
    );

    await fs.writeText("C:/mock/com.my-chat/v6/files/notes/a.md", "# A");
    await fs.writeBytes("C:/mock/com.my-chat/v6/files/notes/a.bin", new Uint8Array([1, 2, 3]));
    expect(await fs.readText("C:/mock/com.my-chat/v6/files/notes/a.md")).toBe("# A");
    expect([...(await fs.readBytes("C:/mock/com.my-chat/v6/files/notes/a.bin"))]).toEqual([
      1, 2, 3,
    ]);
    expect(await fs.list("C:/mock/com.my-chat/v6/files/notes")).toEqual(["a.bin", "a.md"]);
    expect(await fs.list("C:/mock/com.my-chat/v6/files")).toEqual(["games", "notes"]);

    const st = await fs.stat("C:/mock/com.my-chat/v6/files/notes/a.md");
    expect(st).toMatchObject({ exists: true, isFile: true, isDir: false, size: 3 });
    expect(await fs.stat("C:/mock/com.my-chat/v6/files/notes")).toMatchObject({
      exists: true,
      isDir: true,
    });
    expect(await fs.stat("C:/mock/com.my-chat/v6/files/nope")).toMatchObject({
      exists: false,
      isFile: false,
      isDir: false,
    });

    await fs.mkdir("C:/mock/com.my-chat/v6/files/newdir");
    await fs.rename("C:/mock/com.my-chat/v6/files/notes", "C:/mock/com.my-chat/v6/files/archive");
    expect(mock.getFile("C:/mock/com.my-chat/v6/files/archive/a.md")).toBe("# A");
    expect(mock.getFile("C:/mock/com.my-chat/v6/files/notes/a.md")).toBeUndefined();

    await fs.remove("C:/mock/com.my-chat/v6/files/archive");
    expect(await fs.list("C:/mock/com.my-chat/v6/files")).toEqual(["games"]);

    await expect(fs.readText("C:/mock/com.my-chat/v6/files/missing.txt")).rejects.toThrow(
      "file not found"
    );
    // 调用记录
    expect(mock.calls.some((c) => c.api === "fs" && c.method === "readText")).toBe(true);
  });

  it("window：openSecondary 记录 + 回调；closeSelf 计数；置顶/迷你状态表", async () => {
    const seen: string[] = [];
    const mock = createMockHost({ onOpenSecondary: (o) => seen.push(`${o.label}|${o.hash}`) });
    await mock.host.window.openSecondary({
      label: "game-snake",
      hash: "#/games?play=snake&standalone=1",
      width: 1024,
      height: 768,
    });
    expect(mock.openedSecondary).toHaveLength(1);
    expect(seen).toEqual(["game-snake|#/games?play=snake&standalone=1"]);
    await mock.host.window.closeSelf();
    expect(mock.windowState.closed).toBe(1);
    await mock.host.window.setAlwaysOnTop("pip-v1", true);
    await mock.host.window.setMiniMode("pip-v1", true);
    expect(mock.windowState.alwaysOnTop).toEqual({ "pip-v1": true });
    expect(mock.windowState.mini).toEqual({ "pip-v1": true });
  });

  it("其余命名空间：dialog/clipboard/notify/opener/voice/components/app/backup/migration 有确定行为并记录调用", async () => {
    const mock = createMockHost({
      version: "0.6.0-test",
      openFileResult: "C:/tmp/a.txt",
      logTail: "line1\nline2",
    });
    const host = mock.host;
    expect(await host.dialog.openFile({ filters: [{ name: "Text", extensions: ["txt"] }] })).toBe(
      "C:/tmp/a.txt"
    );
    await host.clipboard.writeText("hello");
    expect(await host.clipboard.readText()).toBe("hello");
    expect(await host.clipboard.readImage()).toBeNull();
    mock.clipboard.image = "base64png";
    expect(await host.clipboard.readImage()).toBe("base64png");
    await host.notify.notify("标题", "正文");
    expect(mock.notifications).toEqual([{ title: "标题", body: "正文" }]);
    await host.opener.openUrl("https://example.com");
    await host.opener.revealPath("C:/x");
    expect(mock.openedUrls).toEqual(["https://example.com"]);
    expect(mock.revealedPaths).toEqual(["C:/x"]);
    await host.voice.ttsSpeak("你好", { rate: 2 });
    expect(mock.ttss).toEqual([{ text: "你好", opts: { rate: 2 } }]);

    expect(await host.app.version()).toBe("0.6.0-test");
    expect(await host.app.logTail("kernel.log", 10)).toBe("line1\nline2");
    await host.app.restart();
    expect(mock.restarts).toBe(1);
    await host.app.launchInstaller("C:/setup.exe");
    expect(mock.launchedInstallers).toEqual(["C:/setup.exe"]);

    const off = await host.components.onProgress(() => undefined);
    await host.components.install("llama");
    expect(mock.installedComponents).toEqual(["llama"]);
    off();
    expect(await host.components.start("llama", { port: 1 })).toMatchObject({
      ok: true,
      id: "llama",
    });
    expect(mock.startedComponents).toEqual(["llama"]);
    await host.components.stop("llama");
    expect(mock.startedComponents).toEqual([]);
    expect(typeof (await host.components.transcribe("a.wav"))).toBe("string");
    expect(await host.components.status()).toHaveProperty("llama");

    await host.backup.create("C:/backup");
    expect(mock.backupCalls.map((c) => c.method)).toEqual(["create"]);
    expect(await host.migration.preflight()).toEqual({ ok: true });
    expect(await host.migration.registerLs([1, 2, 3])).toMatchObject({ registered: 3 });
    expect(mock.migrationCalls.map((c) => c.method)).toEqual(["preflight", "registerLs"]);
    const offP = await host.migration.onProgress(() => undefined);
    offP();

    mock.reset();
    expect(mock.calls).toEqual([]);
    expect(mock.files.size).toBe(0);
    expect(mock.restarts).toBe(0);
  });

  it("narrowHostApi 收窄：未授予命名空间调用即 host/denied 且不触达底层；builtin 全量放行", async () => {
    const mock = createMockHost();
    const narrowed = narrowHostApi(mock.host, ["host:dialog", "host:window"]);
    // 允许的命名空间直通 mock
    expect(narrowed.dialog).toBe(mock.host.dialog);
    expect(narrowed.window).toBe(mock.host.window);
    // 未授予的命名空间：调用即拒绝（host/denied），且不触达 mock（无调用记录）
    await expect(narrowed.fs.readText("C:/x")).rejects.toMatchObject({
      code: HOST_ERROR_CODES.denied,
    });
    await expect(narrowed.backup.create("C:/b")).rejects.toMatchObject({
      code: HOST_ERROR_CODES.denied,
    });
    await expect(narrowed.migration.run()).rejects.toMatchObject({ code: HOST_ERROR_CODES.denied });
    expect(
      mock.calls.filter((c) => c.api === "fs" || c.api === "backup" || c.api === "migration")
    ).toEqual([]);
    // 允许的命名空间可正常调用
    mock.setFile("C:/x", "ok");
    await expect(narrowed.dialog.openFile()).resolves.toBe("");
    // builtin 视为全量
    const full = narrowHostApi(mock.host, "builtin");
    expect(await full.app.version()).toBe("0.6.0");
    mock.setFile("C:/base", "v");
    expect(await full.fs.readText("C:/base")).toBe("v");
  });
});

describe("mockKernel（KernelClient + 最小 KernelRuntime）", () => {
  it("默认 ready：rpc 记录调用并返回 handler/常量；未注册抛 mock/not-found；failNext 一次性失败", async () => {
    const kernel = createMockKernel({
      rpc: { "notes/list": { notes: [] }, "notes/count": () => 3 },
    });
    expect(kernel.client.status()).toMatchObject({
      state: "ready",
      version: MOCK_KERNEL_VERSION,
      latencyMs: 0,
    });
    expect(await kernel.client.rpc("notes", "list", {})).toEqual({ notes: [] });
    expect(await kernel.client.rpc("notes", "count")).toBe(3);
    expect(kernel.calls).toEqual([
      { ns: "notes", method: "list", args: {} },
      { ns: "notes", method: "count", args: {} },
    ]);
    await expect(kernel.client.rpc("notes", "missing")).rejects.toMatchObject({
      code: "mock/not-found",
    });

    kernel.failNext("notes", "list", "notes/boom", "磁盘坏了");
    await expect(kernel.client.rpc("notes", "list")).rejects.toMatchObject({
      code: "notes/boom",
      message: "磁盘坏了",
    });
    expect(await kernel.client.rpc("notes", "list")).toEqual({ notes: [] });

    kernel.handle("todo", "list", () => ({ todos: [1] }));
    expect(await kernel.client.rpc("todo", "list")).toEqual({ todos: [1] });
    kernel.unhandle("todo", "list");
    await expect(kernel.client.rpc("todo", "list")).rejects.toMatchObject({
      code: "mock/not-found",
    });
  });

  it("状态机：非 ready 时 rpc/stream 抛 kernel/starting|not-ready；subscribeStatus/setState/setLatency 通知", async () => {
    const kernel = createMockKernel({ rpc: { "session/list": [] } });
    const seen: string[] = [];
    const off = kernel.client.subscribeStatus((s) => seen.push(`${s.state}:${s.generation}`));
    kernel.setState("restarting");
    expect(kernel.client.status().state).toBe("connecting");
    await expect(kernel.client.rpc("session", "list")).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.starting,
    });
    kernel.setState("failed");
    expect(kernel.client.status().state).toBe("down");
    await expect(kernel.client.rpc("session", "list")).rejects.toMatchObject({
      code: KERNEL_LOCAL_CODES.notReady,
    });
    kernel.setState("ready", { generation: 2 });
    expect(kernel.client.status()).toMatchObject({ state: "ready", generation: 2 });
    kernel.setLatency(2500);
    expect(kernel.client.status().state).toBe("degraded");
    expect(seen).toEqual(["connecting:1", "down:1", "ready:2", "degraded:2"]);
    off();
    kernel.setLatency(1);
    expect(seen).toHaveLength(4);
    expect(await kernel.client.rpc("session", "list")).toEqual([]);
  });

  it("stream：数组逐项产出、异步迭代器工厂可用、未注册为空流、非 ready 抛错；signal 中止", async () => {
    const kernel = createMockKernel();
    kernel.setStream("llm", "generate", [{ delta: "a" }, { delta: "b" }]);
    const got: unknown[] = [];
    for await (const v of kernel.client.stream("llm", "generate", { prompt: "hi" })) got.push(v);
    expect(got).toEqual([{ delta: "a" }, { delta: "b" }]);
    expect(kernel.streamCalls).toEqual([{ ns: "llm", method: "generate", args: { prompt: "hi" } }]);

    kernel.setStream("media", "progress", async function* () {
      yield { p: 1 };
      yield { p: 2 };
    });
    const progress: unknown[] = [];
    for await (const v of kernel.client.stream("media", "progress")) progress.push(v);
    expect(progress).toEqual([{ p: 1 }, { p: 2 }]);

    const empty: unknown[] = [];
    for await (const v of kernel.client.stream("nothing", "here")) empty.push(v);
    expect(empty).toEqual([]);

    const controller = new AbortController();
    kernel.setStream("llm", "many", [1, 2, 3, 4]);
    const partial: unknown[] = [];
    for await (const v of kernel.client.stream("llm", "many", {}, { signal: controller.signal })) {
      partial.push(v);
      controller.abort();
    }
    expect(partial).toEqual([1]);

    kernel.setState("restarting");
    await expect(
      (async () => {
        for await (const v of kernel.client.stream("llm", "generate")) void v;
      })()
    ).rejects.toMatchObject({ code: KERNEL_LOCAL_CODES.starting });
  });

  it("events：先入队后消费 + 等待者推送；filter 按事件名；emitEvent/emitWaterfall 生成规范帧", async () => {
    const kernel = createMockKernel();
    kernel.emitEvent("agent/message", { text: "hi" });
    kernel.emitEvent("session/finished", { ok: true });
    const collected: string[] = [];
    for await (const ev of kernel.client.events(["agent/message"])) {
      if (ev.kind === "emit") collected.push(ev.event);
      if (collected.length === 1) break;
    }
    expect(collected).toEqual(["agent/message"]);

    // 清空上一步遗留队列（session/finished 未被消费），再验证等待者推送
    kernel.reset();
    const iterator = kernel.client.events()[Symbol.asyncIterator]();
    const pending = iterator.next();
    kernel.emitWaterfall("approval/request", "evt-1", "agent-1", { tool: "shell" });
    const first = await pending;
    expect(first.done).toBe(false);
    expect(first.value).toMatchObject({
      kind: "waterfall",
      event: "approval/request",
      eventId: "evt-1",
      agentId: "agent-1",
    });
    kernel.emit({ kind: "reset", generation: 0, reason: "test" });
    const second = await iterator.next();
    expect(second.value).toMatchObject({ kind: "reset" });
  });

  it("runtime：restart 记录原因并在 ready/failed 时转 restarting；respondEvent 记录回执", async () => {
    const kernel = createMockKernel();
    await kernel.runtime.restart("ui-restart");
    expect(kernel.restarts).toEqual(["ui-restart"]);
    expect(kernel.runtime.gateway.getSnapshot().state).toBe("restarting");
    await kernel.runtime.restart("again");
    expect(kernel.restarts).toEqual(["ui-restart", "again"]);
    kernel.setState("failed");
    await kernel.runtime.restart("retry");
    expect(kernel.runtime.gateway.getSnapshot().state).toBe("restarting");
    kernel.setState("ready");
    const payload = {
      clientId: "c1",
      eventId: "e1",
      outcome: { kind: "next" as const },
    };
    await kernel.runtime.respondEvent(payload);
    expect(kernel.respondedEvents).toEqual([payload]);
    expect(typeof kernel.runtime.gateway.getLatency()).toBe("number");
    kernel.reset();
    expect(kernel.restarts).toEqual([]);
    expect(kernel.calls).toEqual([]);
  });

  it("createMockServices / createStubRegistry：27 个存根面板；navigate 记录并写 hash；i18n 可用", async () => {
    const registry = createStubRegistry();
    expect(registry.list()).toHaveLength(27);
    expect(registry.get("chat")?.module).toBeTruthy();

    const mock = createMockServices();
    expect(mock.services.registry.list()).toHaveLength(27);
    mock.services.navigate("#/notes", { replace: true });
    expect(mock.navigations).toEqual(["#/notes"]);
    expect(mock.services.i18n.t("shells.space.work")).toBe("工作");
    expect(mock.services.i18n.locale).toBe("zh-CN");
  });
});
