// src/host/host.test.ts — 命令终稿表（66 = 63 host + 3 kernel）+ 参数名 + 能力收窄（host:dialog / host:fs:appdata/<sub> …）。
import { describe, expect, it } from "vitest";
import {
  ALL_HOST_COMMANDS,
  HOST_COMMANDS,
  NEW_HOST_COMMANDS,
  RETAINED_OLD_COMMANDS,
} from "./commands";
import { createHostApi } from "./index";
import { isWithinDirectory, narrowHostApi } from "./narrow";
import { HOST_ERROR_CODES, HostError, base64ToBytes, bytesToBase64, type InvokeFn } from "./tauri";
import type { HostMigrationProgress } from "./types";

interface Invoked {
  command: string;
  args: Record<string, unknown> | undefined;
}

function fakeInvoke(
  result: (command: string, args?: Record<string, unknown>) => unknown = () => null
) {
  const invoked: Invoked[] = [];
  const invoke = async (command: string, args?: Record<string, unknown>) => {
    invoked.push({ command, args });
    return result(command, args);
  };
  return { invoked, invoke };
}

const RETAINED_NAMES = [
  "get_app_dir",
  "restart_app",
  "read_file",
  "write_file",
  "delete_item",
  "list_dir",
  "create_dir",
  "read_file_bytes",
  "write_file_bytes",
  "pick_file",
  "extract_document_text",
  "ocr_image",
  "create_backup",
  "list_backups",
  "restore_backup",
  "delete_backup",
  "webdav_upload",
  "webdav_list",
  "webdav_download",
  "llama_start",
  "llama_stop",
  "llama_status",
  "sd_start",
  "sd_stop",
  "sd_status",
  "bundled_runtimes",
  "whisper_status",
  "whisper_download_model",
  "whisper_transcribe",
  "whisper_cancel",
  "get_app_version",
  "check_update",
  "download_update",
  "launch_installer",
  "apply_incremental_update",
  "bundle_breakdown",
  "read_log_tail",
  "components_status",
  "install_component",
  "ensure_ocr_data",
];
const NEW_NAMES = [
  "secrets_set",
  "secrets_unset",
  "secrets_list_ids",
  "secrets_describe",
  "host_fs_stat",
  "host_fs_rename",
  "host_fs_read_bytes",
  "host_fs_write_bytes",
  "host_window_open_secondary",
  "host_window_set_always_on_top",
  "host_window_set_mini_mode",
  "host_notify_send",
  "host_clipboard_read_text",
  "host_clipboard_write_text",
  "host_clipboard_read_image",
  "host_tts_speak",
  "v6_preflight",
  "v6_dump_sled",
  "v6_collect_files",
  "v6_register_ls",
  "v6_run",
  "v6_verify",
  "v6_rollback",
];

describe("HOST_COMMANDS 静态表（FREEZE §8）", () => {
  it("保留旧 40 条 + 新增非内核 23 条 = 63 条，名字与终稿一致、无重复", () => {
    expect(RETAINED_OLD_COMMANDS).toHaveLength(40);
    expect(NEW_HOST_COMMANDS).toHaveLength(23);
    expect(ALL_HOST_COMMANDS).toHaveLength(63);
    expect(new Set(ALL_HOST_COMMANDS).size).toBe(63);
    expect([...RETAINED_OLD_COMMANDS].sort()).toEqual([...RETAINED_NAMES].sort());
    expect([...NEW_HOST_COMMANDS].sort()).toEqual([...NEW_NAMES].sort());
    // 加上 kernel_info/kernel_restart/kernel_log_tail（src/kernel/gateway.ts）= 66
    expect(ALL_HOST_COMMANDS).not.toContain("kernel_info");
    expect(ALL_HOST_COMMANDS).not.toContain("stream_chat"); // 已删除的旧命令不得出现
    expect(HOST_COMMANDS.writeFileBytes).toBe("write_file_bytes");
  });
});

describe("createHostApi 参数名契约（对齐 W3-B Rust 签名 / 旧 9ebddc2 参数名）", () => {
  it("fs：readText/writeText/list/mkdir/remove 走保留旧命令；writeBytes/stat/rename 走新增 host_fs_*", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "get_app_dir") return "C:\\Users\\u\\AppData\\Roaming\\com.my-chat";
      if (cmd === "list_dir") return ["a.json"];
      if (cmd === "host_fs_stat")
        return { exists: true, isFile: true, isDir: false, size: 3, modifiedMs: 123 };
      if (cmd === "read_file") return "hello";
      return null;
    });
    const host = createHostApi({ invoke });
    await expect(host.fs.readText("C:\\x\\a.txt")).resolves.toBe("hello");
    expect(invoked[0]).toEqual({ command: "read_file", args: { path: "C:\\x\\a.txt" } });
    await host.fs.writeText("p", "c");
    expect(invoked[1]).toEqual({ command: "write_file", args: { path: "p", content: "c" } });
    await host.fs.list("d");
    expect(invoked[2]).toEqual({ command: "list_dir", args: { path: "d" } });
    await host.fs.mkdir("d");
    expect(invoked[3]).toEqual({ command: "create_dir", args: { path: "d" } });
    await host.fs.remove("d");
    expect(invoked[4]).toEqual({ command: "delete_item", args: { path: "d" } });
    await host.fs.rename("a", "b");
    expect(invoked[5]).toEqual({ command: "host_fs_rename", args: { from: "a", to: "b" } });
    await expect(host.fs.stat("a")).resolves.toEqual({
      exists: true,
      isFile: true,
      isDir: false,
      size: 3,
      modifiedMs: 123,
    });
    expect(invoked[6]).toEqual({ command: "host_fs_stat", args: { path: "a" } });
    await host.fs.writeBytes("a", new Uint8Array([9, 9]));
    expect(invoked[7]).toEqual({
      command: "host_fs_write_bytes",
      args: { path: "a", dataBase64: "CQk=" },
    });
    await expect(host.fs.dataRoot()).resolves.toBe(
      "C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6"
    );
    await expect(host.fs.filesRoot()).resolves.toBe(
      "C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6\\files"
    );
  });

  it("dialog/window/notify/clipboard/voice：参数名对齐（filterName/filterExts、label/alwaysOnTop/enabled …）", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "pick_file") return "C:\\f.pdf";
      if (cmd === "host_clipboard_read_text") return "clip";
      return null;
    });
    const host = createHostApi({ invoke });
    await expect(
      host.dialog.openFile({ filters: [{ name: "PDF", extensions: ["pdf"] }] })
    ).resolves.toBe("C:\\f.pdf");
    expect(invoked[0]).toEqual({
      command: "pick_file",
      args: { filterName: "PDF", filterExts: ["pdf"] },
    });
    await host.dialog.openFile();
    expect(invoked[1]).toEqual({ command: "pick_file", args: {} });
    await host.window.openSecondary({ label: "secondary-1", hash: "#/video?mini=v1" });
    expect(invoked[2]).toEqual({
      command: "host_window_open_secondary",
      args: { label: "secondary-1", hash: "#/video?mini=v1" },
    });
    await host.window.setAlwaysOnTop("pip-1", true);
    expect(invoked[3]).toEqual({
      command: "host_window_set_always_on_top",
      args: { label: "pip-1", alwaysOnTop: true },
    });
    await host.window.setMiniMode("pip-1", true);
    expect(invoked[4]).toEqual({
      command: "host_window_set_mini_mode",
      args: { label: "pip-1", enabled: true },
    });
    await host.notify.notify("标题", "内容");
    expect(invoked[5]).toEqual({
      command: "host_notify_send",
      args: { title: "标题", body: "内容" },
    });
    await host.clipboard.writeText("abc");
    expect(invoked[6]).toEqual({ command: "host_clipboard_write_text", args: { text: "abc" } });
    await expect(host.clipboard.readText()).resolves.toBe("clip");
    expect(invoked[7]).toEqual({ command: "host_clipboard_read_text", args: {} });
    await host.voice.ttsSpeak("你好", { rate: 2, voice: "Huihui" });
    expect(invoked[8]).toEqual({
      command: "host_tts_speak",
      args: { text: "你好", rate: 2, voice: "Huihui" },
    });
  });

  it("components/app/backup/migration/secrets：旧命令参数名（cfg / audioPath / file+maxBytes / manifestUrl / destDir / refName …）", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "get_app_version") return "0.6.0";
      if (cmd === "components_status") return '{"llama":true}';
      if (cmd === "whisper_transcribe") return "hello";
      if (cmd === "secrets_list_ids") return ["MYCHAT_MODEL_OPENAI"];
      if (cmd === "secrets_describe") return { configured: true, masked: "…abcd" };
      return null;
    });
    const host = createHostApi({ invoke });
    await expect(host.app.version()).resolves.toBe("0.6.0");
    await host.components.start("llama", { port: 8143 });
    expect(invoked[1]).toEqual({ command: "llama_start", args: { cfg: { port: 8143 } } });
    await host.components.start("sdcpp");
    expect(invoked[2]).toEqual({ command: "sd_start", args: { cfg: {} } });
    await host.components.stop("sdcpp");
    expect(invoked[3]).toEqual({ command: "sd_stop", args: {} });
    await expect(host.components.status()).resolves.toEqual({ llama: true });
    await expect(host.components.transcribe("a.wav")).resolves.toBe("hello");
    expect(invoked[5]).toEqual({ command: "whisper_transcribe", args: { audioPath: "a.wav" } });
    await host.components.whisperDownloadModel("base");
    expect(invoked[6]).toEqual({ command: "whisper_download_model", args: { size: "base" } });
    await host.components.install("ffmpeg", { url: "https://x/y.zip", sha256: "ab" });
    expect(invoked[7]).toEqual({
      command: "install_component",
      args: { id: "ffmpeg", url: "https://x/y.zip", sha256: "ab" },
    });
    await host.app.logTail("app.log", 4096);
    expect(invoked[8]).toEqual({
      command: "read_log_tail",
      args: { file: "app.log", maxBytes: 4096 },
    });
    await host.app.checkUpdate("https://m");
    expect(invoked[9]).toEqual({ command: "check_update", args: { manifestUrl: "https://m" } });
    await host.app.downloadUpdate("u", "d", "sha");
    expect(invoked[10]).toEqual({
      command: "download_update",
      args: { url: "u", dest: "d", expectedSha256: "sha" },
    });
    await host.backup.create("D:\\bk");
    expect(invoked[11]).toEqual({ command: "create_backup", args: { destDir: "D:\\bk" } });
    await host.backup.webdavDownload("https://dav", "u", "p", "a.zip");
    expect(invoked[12]).toEqual({
      command: "webdav_download",
      args: { url: "https://dav", username: "u", password: "p", name: "a.zip" },
    });
    await host.migration.registerLs([{ k: "v" }]);
    expect(invoked[13]).toEqual({ command: "v6_register_ls", args: { entries: [{ k: "v" }] } });
    await host.migration.preflight();
    expect(invoked[14]).toEqual({ command: "v6_preflight", args: {} });
    await host.secrets.set("MYCHAT_MODEL_OPENAI", "sk-x");
    expect(invoked[15]).toEqual({
      command: "secrets_set",
      args: { refName: "MYCHAT_MODEL_OPENAI", value: "sk-x" },
    });
    await expect(host.secrets.listIds()).resolves.toEqual(["MYCHAT_MODEL_OPENAI"]);
    await expect(host.secrets.describe("MYCHAT_MODEL_OPENAI")).resolves.toEqual({
      configured: true,
      masked: "…abcd",
    });
    expect(invoked[17]).toEqual({
      command: "secrets_describe",
      args: { refName: "MYCHAT_MODEL_OPENAI" },
    });
  });

  it("base64 往返（含无 atob/btoa 的 Node 路径）", () => {
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});

/** 模拟 Tauri 对 `Result<_, String>` 的 Err：reject 值是字符串（不是 Error 实例）。 */
function invokeRejectingString(reason: unknown): InvokeFn {
  return () => Promise.reject(reason as Error);
}

describe("host.docs（extract_document_text / ocr_image）：命令名/参数名、错误归一", () => {
  it("extractDocumentText → { path }；ocrImage → { path }；返回值转字符串", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "extract_document_text") return "PDF 文本";
      if (cmd === "ocr_image") return "OCR 文本";
      return null;
    });
    const host = createHostApi({ invoke });
    await expect(host.docs.extractDocumentText("C:\\docs\\a.pdf")).resolves.toBe("PDF 文本");
    await expect(host.docs.ocrImage("C:\\pics\\b.png")).resolves.toBe("OCR 文本");
    expect(invoked).toEqual([
      { command: "extract_document_text", args: { path: "C:\\docs\\a.pdf" } },
      { command: "ocr_image", args: { path: "C:\\pics\\b.png" } },
    ]);
  });

  it("Rust Err（字符串 reject）归一为 HostError：未授权→host/denied、不支持的扩展名→host/unsupported、其余→host/unavailable（原始消息保留）", async () => {
    await expect(
      createHostApi({
        invoke: invokeRejectingString(
          "拒绝读取未授权路径（需经文件对话框选择，或在应用数据目录内）: C:\\Windows\\a.pdf"
        ),
      }).docs.extractDocumentText("C:\\Windows\\a.pdf")
    ).rejects.toMatchObject({
      name: "HostError",
      code: HOST_ERROR_CODES.denied,
      message: expect.stringContaining("拒绝读取未授权路径"),
    });

    await expect(
      createHostApi({ invoke: invokeRejectingString("暂不支持的文件类型: .exe") }).docs.ocrImage(
        "C:\\a.exe"
      )
    ).rejects.toMatchObject({
      name: "HostError",
      code: HOST_ERROR_CODES.unsupported,
      message: "暂不支持的文件类型: .exe",
    });

    await expect(
      createHostApi({
        invoke: invokeRejectingString("未检测到 tesseract。请先安装：`winget install …`"),
      }).docs.ocrImage("C:\\a.png")
    ).rejects.toMatchObject({
      name: "HostError",
      code: HOST_ERROR_CODES.unavailable,
      message: expect.stringContaining("未检测到 tesseract"),
    });
  });

  it("Error 实例 reject 同样归一为 HostError(host/unavailable)；已是 HostError（非 Tauri）原样透传", async () => {
    const threadHost = createHostApi({
      invoke: () => Promise.reject(new Error("文档解析线程错误: task panicked")),
    });
    const threadErr = await threadHost.docs
      .extractDocumentText("C:\\a.pdf")
      .catch((e: unknown) => e);
    expect(threadErr).toBeInstanceOf(HostError);
    expect(threadErr).toMatchObject({
      code: HOST_ERROR_CODES.unavailable,
      message: "文档解析线程错误: task panicked",
    });

    const notTauri = new HostError(HOST_ERROR_CODES.notTauri, "Tauri runtime unavailable");
    const offRuntime = createHostApi({ invoke: () => Promise.reject(notTauri) });
    const err = await offRuntime.docs.ocrImage("C:\\a.png").catch((e: unknown) => e);
    expect(err).toBe(notTauri);
    expect(err).toMatchObject({ code: HOST_ERROR_CODES.notTauri });
  });
});

describe("host.migration.run(force?) 与迁移事件载荷形状", () => {
  it("run() 无参 → {}（Rust force=None）；run(true)/run(false) 透传 force；结果 JSON 解析", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) =>
      cmd === "v6_run" ? '{"status":"converted","phase":"converted"}' : null
    );
    const host = createHostApi({ invoke });
    await expect(host.migration.run()).resolves.toEqual({
      status: "converted",
      phase: "converted",
    });
    await host.migration.run(true);
    await host.migration.run(false);
    expect(invoked).toEqual([
      { command: "v6_run", args: {} },
      { command: "v6_run", args: { force: true } },
      { command: "v6_run", args: { force: false } },
    ]);
  });

  it("HostMigrationProgress：progress 的 done/total/percent 是数字（Rust migration://progress）；done 事件字段同接口承载", () => {
    const progress: HostMigrationProgress = {
      phase: "convert",
      entity: "messages",
      done: 3,
      total: 12,
      percent: 25,
    };
    const done: HostMigrationProgress = {
      status: "complete",
      runId: "run-1",
      phase: "complete",
      reportPath: "C:\\v6\\migration\\report.json",
      failures: 0,
      secrets: { locked: [] },
    };
    expect(typeof progress.done).toBe("number");
    expect(progress.done).toBe(3);
    expect(progress.total).toBe(12);
    expect(progress.percent).toBe(25);
    expect(done.status).toBe("complete");
    expect(done.failures).toBe(0);
  });
});

describe("host.fs.readBytes：子树直读 host_fs_read_bytes / 外部路径回退保留命令 read_file_bytes", () => {
  const ROOT = "C:\\Users\\u\\AppData\\Roaming\\com.my-chat";
  const IN_FILES = `${ROOT}\\v6\\files\\characters\\card.png`;
  const IN_REPORTS = `${ROOT}\\v6\\reports\\r.json`;
  const EXTERNAL = "C:\\Users\\u\\Pictures\\picked-card.png";

  function bytesInvoke(extra?: (cmd: string, args?: Record<string, unknown>) => unknown) {
    return fakeInvoke((cmd, args) => {
      if (cmd === "get_app_dir") return ROOT;
      if (cmd === "host_fs_read_bytes") return bytesToBase64(new Uint8Array([1, 2, 3]));
      if (cmd === "read_file_bytes") return bytesToBase64(new Uint8Array([7, 8, 9]));
      return extra?.(cmd, args) ?? null;
    });
  }

  it("v6\\files\\** 子树：直读 host_fs_read_bytes（不走回退）", async () => {
    const { invoked, invoke } = bytesInvoke();
    const host = createHostApi({ invoke });
    await expect(host.fs.readBytes(IN_FILES)).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(invoked.map((c) => c.command)).toEqual(["get_app_dir", "host_fs_read_bytes"]);
    expect(invoked[1]).toEqual({ command: "host_fs_read_bytes", args: { path: IN_FILES } });
  });

  it("v6\\reports\\** 子树：同样直读 host_fs_read_bytes", async () => {
    const { invoked, invoke } = bytesInvoke();
    const host = createHostApi({ invoke });
    await expect(host.fs.readBytes(IN_REPORTS)).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(invoked.map((c) => c.command)).toEqual(["get_app_dir", "host_fs_read_bytes"]);
  });

  it("外部路径（对话框选取的 PNG 角色卡/头像/.mychat-game zip）：回退 read_file_bytes（旧参数名 {path}）", async () => {
    const { invoked, invoke } = bytesInvoke();
    const host = createHostApi({ invoke });
    await expect(host.fs.readBytes(EXTERNAL)).resolves.toEqual(new Uint8Array([7, 8, 9]));
    expect(invoked.map((c) => c.command)).toEqual(["get_app_dir", "read_file_bytes"]);
    expect(invoked[1]).toEqual({ command: "read_file_bytes", args: { path: EXTERNAL } });
  });

  it("越权/未登记路径：Rust 拒绝（read_file_bytes Err）→ 回退调用 reject，且不先打 host_fs_read_bytes", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "get_app_dir") return ROOT;
      if (cmd === "read_file_bytes")
        throw new Error(
          "拒绝读取未授权路径（需经文件对话框选择，或在应用数据目录内）: C:\\Windows\\a.png"
        );
      return null;
    });
    const host = createHostApi({ invoke });
    await expect(host.fs.readBytes("C:\\Windows\\a.png")).rejects.toThrow(/拒绝读取未授权路径/);
    expect(invoked.map((c) => c.command)).toEqual(["get_app_dir", "read_file_bytes"]);
  });

  it("含 .. 的伪子树路径（v6\\files\\..\\..\\x）：不算子树根内 → 走 read_file_bytes 由 Rust 拒绝", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "get_app_dir") return ROOT;
      if (cmd === "read_file_bytes") throw new Error("拒绝读取未授权路径");
      return null;
    });
    const evil = `${ROOT}\\v6\\files\\..\\..\\Windows\\a.png`;
    const host = createHostApi({ invoke });
    await expect(host.fs.readBytes(evil)).rejects.toThrow(/拒绝读取未授权路径/);
    expect(invoked.some((c) => c.command === "host_fs_read_bytes")).toBe(false);
    expect(invoked.some((c) => c.command === "read_file_bytes")).toBe(true);
  });

  it("能力收窄（host:fs:appdata/games）：相对路径解析进 v6\\files\\games → 仍走子树直读", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "get_app_dir") return ROOT;
      if (cmd === "host_fs_read_bytes") return bytesToBase64(new Uint8Array([5]));
      return null;
    });
    const full = createHostApi({ invoke });
    const host = narrowHostApi(full, ["host:fs:appdata/games"]);
    await expect(host.fs.readBytes("covers/a.png")).resolves.toEqual(new Uint8Array([5]));
    expect(invoked[invoked.length - 1]).toEqual({
      command: "host_fs_read_bytes",
      args: { path: `${ROOT}\\v6\\files\\games\\covers\\a.png` },
    });
    expect(invoked.some((c) => c.command === "read_file_bytes")).toBe(false);
  });
});

describe("narrowHostApi（FC-03 能力收窄）", () => {
  it("builtin = 全量（不含 secrets）；空能力 = 全部拒绝（host/denied + capability）", async () => {
    const { invoked, invoke } = fakeInvoke(() => "x");
    const full = createHostApi({ invoke });
    const builtin = narrowHostApi(full, "builtin");
    expect("secrets" in builtin).toBe(false);
    await expect(builtin.fs.readText("p")).resolves.toBe("x");
    expect(invoked).toHaveLength(1);

    const none = narrowHostApi(full, []);
    await expect(none.dialog.openFile()).rejects.toMatchObject({
      name: "HostError",
      code: HOST_ERROR_CODES.denied,
      capability: "host:dialog",
    });
    await expect(none.fs.readText("p")).rejects.toBeInstanceOf(HostError);
    await expect(none.window.closeSelf()).rejects.toMatchObject({ capability: "host:window" });
    await expect(none.notify.notify("t", "b")).rejects.toMatchObject({ capability: "host:notify" });
    await expect(none.components.status()).rejects.toMatchObject({ capability: "host:components" });
    await expect(none.backup.list("d")).rejects.toMatchObject({ capability: "host:backup" });
    await expect(none.migration.preflight()).rejects.toMatchObject({ capability: "builtin" });
    await expect(none.voice.ttsSpeak("t")).rejects.toMatchObject({ capability: "host:voice" });
    expect(invoked).toHaveLength(1); // 被拒绝的调用不触达 Tauri
  });

  it("只声明 host:dialog 时仅 dialog 可用", async () => {
    const { invoke } = fakeInvoke(() => "C:\\picked");
    const full = createHostApi({ invoke });
    const host = narrowHostApi(full, ["host:dialog", "ui:notify"]);
    await expect(host.dialog.openFile()).resolves.toBe("C:\\picked");
    await expect(host.notify.notify("t", "b")).rejects.toMatchObject({ capability: "host:notify" });
    await expect(host.opener.openUrl("https://example.com")).rejects.toMatchObject({
      capability: "host:opener",
    });
  });

  it("host.docs：builtin 可用；令牌列表一律拒绝（host/denied + capability builtin）且不触达 Tauri；secrets 不放行", async () => {
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "extract_document_text") return "doc text";
      if (cmd === "ocr_image") return "ocr text";
      return null;
    });
    const full = createHostApi({ invoke });
    const builtin = narrowHostApi(full, "builtin");
    expect("secrets" in builtin).toBe(false);
    await expect(builtin.docs.extractDocumentText("C:\\f.pdf")).resolves.toBe("doc text");
    await expect(builtin.docs.ocrImage("C:\\i.png")).resolves.toBe("ocr text");
    expect(invoked).toEqual([
      { command: "extract_document_text", args: { path: "C:\\f.pdf" } },
      { command: "ocr_image", args: { path: "C:\\i.png" } },
    ]);

    const granted = narrowHostApi(full, [
      "host:dialog",
      "host:fs:appdata/games",
      "host:components",
    ]);
    expect("secrets" in granted).toBe(false);
    expect(granted.docs).not.toBe(full.docs);
    await expect(granted.docs.extractDocumentText("C:\\f.pdf")).rejects.toMatchObject({
      name: "HostError",
      code: HOST_ERROR_CODES.denied,
      capability: "builtin",
    });
    await expect(granted.docs.ocrImage("C:\\i.png")).rejects.toMatchObject({
      name: "HostError",
      code: HOST_ERROR_CODES.denied,
      capability: "builtin",
    });
    // 未授予的命名空间仍拒绝，且被拒调用不触达 Tauri（invoked 仍只有上面 builtin 的 2 次）
    await expect(granted.migration.run()).rejects.toMatchObject({ capability: "builtin" });
    await expect(granted.backup.list("d")).rejects.toMatchObject({ capability: "host:backup" });
    expect(invoked).toHaveLength(2);
  });

  it("host:fs:appdata/<sub>：相对路径自动前缀到 v6/files/<sub>；绝对路径必须在子树内；.. 拒绝", async () => {
    const root = "C:\\Users\\u\\AppData\\Roaming\\com.my-chat";
    const { invoked, invoke } = fakeInvoke((cmd) => {
      if (cmd === "get_app_dir") return root;
      if (cmd === "read_file") return "data";
      return null;
    });
    const full = createHostApi({ invoke });
    const host = narrowHostApi(full, ["host:fs:appdata/games"]);
    await expect(host.fs.readText("saves/a.json")).resolves.toBe("data");
    expect(invoked[1]).toEqual({
      command: "read_file",
      args: {
        path: "C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6\\files\\games\\saves\\a.json",
      },
    });
    await expect(
      host.fs.readText("C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6\\files\\games\\x.json")
    ).resolves.toBe("data");
    await expect(
      host.fs.readText("C:\\Users\\u\\AppData\\Roaming\\com.my-chat\\v6\\files\\characters\\x.json")
    ).rejects.toMatchObject({
      code: HOST_ERROR_CODES.denied,
    });
    await expect(host.fs.readText("../characters/x.json")).rejects.toMatchObject({
      code: HOST_ERROR_CODES.denied,
    });
    await expect(host.fs.readText("C:\\Windows\\system.ini")).rejects.toMatchObject({
      code: HOST_ERROR_CODES.denied,
    });
    // 未声明的命名空间仍拒绝
    await expect(host.dialog.openFile()).rejects.toMatchObject({ capability: "host:dialog" });
  });

  it("isWithinDirectory：规范化 + 拒绝 ..（大小写/斜杠不敏感）", () => {
    expect(isWithinDirectory("C:\\a\\v6\\files\\games\\x.json", "c:/a/v6/files/games")).toBe(true);
    expect(isWithinDirectory("C:\\a\\v6\\files\\games2\\x.json", "C:\\a\\v6\\files\\games")).toBe(
      false
    );
    expect(
      isWithinDirectory("C:\\a\\v6\\files\\games\\..\\characters\\x", "C:\\a\\v6\\files\\games")
    ).toBe(false);
    expect(isWithinDirectory("C:\\a\\v6\\files\\games", "C:\\a\\v6\\files\\games")).toBe(true);
  });
});
