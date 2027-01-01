// tests/plugins/dev-tools.test.ts — 开发者工具（v3 模板 / 诊断报告 / 审计轨迹）+ fixtures 完整性与合法性。

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildV3Template,
  sanitizeV3PluginId,
  validateV3TemplateInput,
} from "@/plugins/developer/template";
import {
  buildPluginDiagnosticsReport,
  diagnosticsReportFileName,
  formatPluginDiagnosticsReport,
  PLUGIN_DIAGNOSTICS_KIND,
} from "@/plugins/developer/diagnostics";
import { validateV3Manifest } from "@/plugins/v3/manifest";
import { describePermissionRisks, risksByTier } from "@/plugins/v3/permissions";
import { validateUserPluginManifest } from "@/plugins/v2/manifest";
import { parsePluginJson } from "@/legacy-plugins/schema";
import { createAuditTrail, createFileAuditSink, createLineAuditSink } from "@/plugins/v3/audit";

const FIXTURES = path.resolve(__dirname, "../fixtures/plugins");

describe("v3 插件模板生成", () => {
  it("sanitizeV3PluginId：小写 / 非法字符→- / 非字母开头前置 com.example. / ≤64", () => {
    expect(sanitizeV3PluginId("  Com.Example.My_Plugin! ")).toBe("com.example.my-plugin");
    expect(sanitizeV3PluginId("123tool")).toBe("com.example.123tool");
    expect(sanitizeV3PluginId("")).toBe("com.example.my-plugin");
    expect(sanitizeV3PluginId("a")).toBe("com.example.a");
    const long = sanitizeV3PluginId("com.example." + "x".repeat(80));
    expect(long.length).toBeLessThanOrEqual(64);
    expect(/^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$/.test(long)).toBe(true);
    expect(/^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$/.test(sanitizeV3PluginId("a"))).toBe(true);
    expect(/^[a-z][a-z0-9-]{1,47}(\.[a-z0-9-]{1,24})*$/.test(sanitizeV3PluginId("123tool"))).toBe(
      true
    );
    expect(long).toBe("com.example." + "x".repeat(24));
  });

  it("validateV3TemplateInput：错误 key 列表", () => {
    expect(validateV3TemplateInput({ id: "", name: "" })).toEqual(["idRequired", "nameRequired"]);
    expect(validateV3TemplateInput({ id: "Bad_ID", name: "x" })).toEqual(["idInvalid"]);
    expect(validateV3TemplateInput({ id: "com.example.ok", name: "x".repeat(81) })).toEqual([
      "nameTooLong",
    ]);
    expect(
      validateV3TemplateInput({ id: "com.example.ok", name: "Ok", description: "d".repeat(501) })
    ).toEqual(["descTooLong"]);
    expect(validateV3TemplateInput({ id: "com.example.ok", name: "Ok" })).toEqual([]);
  });

  it("buildV3Template：manifest 通过 validateV3Manifest；权限按勾选生成；入口源码含白名单 RPC 调用", () => {
    const out = buildV3Template({
      id: "com.example.hello",
      name: "Hello Plugin",
      description: "demo template",
      withPanel: true,
      withStorage: true,
      withNotify: true,
      withNotesRead: true,
    });
    expect(Object.keys(out.files).sort()).toEqual(["plugin.json", "ui/index.js"]);
    const parsed = validateV3Manifest(JSON.parse(out.manifestText) as unknown, {
      files: Object.keys(out.files),
    });
    expect(parsed.ok).toBe(true);
    expect(out.manifest.permissions).toEqual(["ui:notify", "storage:kv", "kernel:notes.read"]);
    expect(out.manifest.engines.mychat).toBe(">=0.6.0 <0.7.0");
    expect(out.entrySource).toContain("export default {");
    expect(out.entrySource).toContain('props.kernel.rpc("notes", "list", {})');
    expect(out.entrySource).toContain("props.host.storage.set(");
    expect(out.entrySource).toContain('"Hello Plugin"');
  });

  it("buildV3Template：不带面板时只生成 plugin.json 且无 ui 字段", () => {
    const out = buildV3Template({ id: "com.example.headless", name: "Headless", withPanel: false });
    expect(Object.keys(out.files)).toEqual(["plugin.json"]);
    expect(out.manifest.ui).toBeUndefined();
    expect(out.manifest.permissions).toEqual([]);
    const parsed = validateV3Manifest(JSON.parse(out.manifestText) as unknown, {
      files: Object.keys(out.files),
    });
    expect(parsed.ok).toBe(true);
  });
});

describe("插件诊断报告", () => {
  it("buildPluginDiagnosticsReport：汇总计数 + 分节 + JSON 可序列化（无凭据字段）", () => {
    const report = buildPluginDiagnosticsReport({
      appVersion: "0.6.0",
      generatedAt: "2027-01-01T00:00:00.000Z",
      installed: [
        { id: "com.example.a", format: "v3" },
        { id: "com.example.b", format: "v2" },
      ],
      kernelAudit: [{ id: "pa-1", action: "install" }],
      uiAudit: [
        {
          id: "pa-2",
          ts: "2027-01-01T00:00:01.000Z",
          pluginId: "com.example.a",
          action: "permission-deny",
          detail: { ns: "providers" },
          actor: "system",
        },
      ],
      marketSources: [{ id: "src-1" }],
      scripts: [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
      errors: ["market/timeout: slow"],
    });
    expect(report.schemaVersion).toBe(1);
    expect(report.kind).toBe(PLUGIN_DIAGNOSTICS_KIND);
    expect(report.generatedAt).toBe("2027-01-01T00:00:00.000Z");
    expect(report.summary).toEqual({
      installed: 2,
      kernelAudit: 1,
      uiAudit: 1,
      marketSources: 1,
      scripts: 3,
      errors: 1,
    });
    expect(report.sections.uiAudit[0]?.action).toBe("permission-deny");
    const text = formatPluginDiagnosticsReport(report);
    expect(JSON.parse(text)).toEqual(report);
    expect(text.toLowerCase()).not.toContain("apikey");
    expect(text.toLowerCase()).not.toContain("password");
  });

  it("diagnosticsReportFileName：时间戳文件名（无冒号/点号）", () => {
    const name = diagnosticsReportFileName(new Date("2027-01-01T12:34:56.789Z"));
    expect(name).toBe("plugins-diag-20270101T123456Z.json");
    expect(/^[A-Za-z0-9._-]+$/.test(name)).toBe(true);
  });
});

describe("前端审计轨迹（PluginAuditTrail）", () => {
  it("record / list（新→旧、过滤）/ 环形上限 / clear / subscribe", () => {
    let tick = 0;
    const trail = createAuditTrail({
      limit: 3,
      now: () => new Date("2027-01-01T00:00:00.000Z"),
      randomId: () => (++tick).toString(16).padStart(6, "0"),
    });
    let notified = 0;
    const unsub = trail.subscribe(() => {
      notified += 1;
    });
    const e1 = trail.record({
      pluginId: "a",
      action: "permission-deny",
      detail: { ns: "providers" },
      actor: "system",
    });
    trail.record({ pluginId: "a", action: "enable", actor: "user" });
    trail.record({ pluginId: "b", action: "permission-deny", actor: "system" });
    trail.record({ pluginId: "b", action: "disable", actor: "user" });
    expect(notified).toBe(4);
    expect(e1.id).toMatch(/^pa-\d{14}-[0-9a-f]{6}$/);
    expect(e1.id.endsWith("-000001")).toBe(true);
    expect(e1.ts).toBe("2027-01-01T00:00:00.000Z");
    const all = trail.list();
    expect(all).toHaveLength(3); // 环形上限 3：最旧的 a/permission-deny 被淘汰
    expect(all[0]?.action).toBe("disable");
    expect(trail.list({ pluginId: "a" })).toHaveLength(1);
    expect(trail.list({ action: "permission-deny" })).toHaveLength(1);
    expect(trail.list({ limit: 1 })).toHaveLength(1);
    trail.clear();
    expect(trail.list()).toEqual([]);
    unsub();
    trail.record({ pluginId: "c", action: "install", actor: "user" });
    expect(notified).toBe(5);
  });

  it("sink：line sink 收到 NDJSON；file sink 追加写且失败吞掉", async () => {
    const lines: string[] = [];
    const trail = createAuditTrail({
      sink: createLineAuditSink((line) => {
        lines.push(line);
      }),
    });
    trail.record({
      pluginId: "p",
      action: "net-fetch",
      detail: { origin: "https://x" },
      actor: "system",
    });
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(parsed["action"]).toBe("net-fetch");
    expect(parsed["pluginId"]).toBe("p");

    const files = new Map<string, string>();
    const fs = {
      readText: async (p: string) => {
        const hit = files.get(p);
        if (hit === undefined) throw new Error("missing");
        return hit;
      },
      writeText: async (p: string, content: string) => {
        files.set(p, content);
      },
    };
    const sink = createFileAuditSink(fs, "v6/reports/plugins-ui-audit.ndjson");
    const trail2 = createAuditTrail({ sink });
    trail2.record({ pluginId: "p1", action: "permission-deny", actor: "system" });
    trail2.record({ pluginId: "p2", action: "permission-deny", actor: "system" });
    await new Promise((r) => setTimeout(r, 10));
    const text = files.get("v6/reports/plugins-ui-audit.ndjson") ?? "";
    expect(text.trim().split("\n")).toHaveLength(2);
    expect(text.endsWith("\n")).toBe(true);
    // 写失败吞掉（不抛给调用方）
    const broken = createAuditTrail({
      sink: createFileAuditSink(
        {
          readText: async () => {
            throw new Error("nope");
          },
          writeText: async () => {
            throw new Error("disk full");
          },
        },
        "x"
      ),
    });
    expect(() => broken.record({ pluginId: "p", action: "install", actor: "user" })).not.toThrow();
    await new Promise((r) => setTimeout(r, 5));
  });
});

describe("tests/fixtures/plugins 合成包完整性", () => {
  it("4 个 zip 存在且非空；源清单逐项合法", () => {
    for (const zip of [
      "v3-ui-notes.mychat3.zip",
      "v3-host-kv.mychat3.zip",
      "v2-hello-panel.mychat-plugin",
      "game-sample.mychat-game",
    ]) {
      const abs = path.join(FIXTURES, "zips", zip);
      expect(existsSync(abs), zip).toBe(true);
      expect(statSync(abs).size, zip).toBeGreaterThan(100);
    }
    const notes = validateV3Manifest(
      JSON.parse(readFileSync(path.join(FIXTURES, "v3-ui-notes/plugin.json"), "utf8")),
      {
        files: ["plugin.json", "ui/index.js"],
      }
    );
    expect(notes.ok).toBe(true);
    const hostKv = validateV3Manifest(
      JSON.parse(readFileSync(path.join(FIXTURES, "v3-host-kv/plugin.json"), "utf8")),
      {
        files: [
          "plugin.json",
          "ui/index.js",
          "host/package.json",
          "host/cordis.patch.yml",
          "host/lib/index.js",
        ],
      }
    );
    expect(hostKv.ok).toBe(true);
    if (hostKv.ok) {
      const risks = describePermissionRisks({
        permissions: hostKv.manifest.permissions,
        host: hostKv.manifest.host,
      });
      expect(risksByTier(risks).high).toEqual([
        "host.bundle",
        "host:storage:domain",
        "host:tools:register",
      ]);
      expect(risksByTier(risks).low).toEqual(["storage:kv"]);
      expect(risksByTier(risks).medium).toEqual(["kernel:notes.read"]);
    }
    const v2 = validateUserPluginManifest(
      JSON.parse(readFileSync(path.join(FIXTURES, "v2-hello-panel/manifest.json"), "utf8"))
    );
    expect(v2.ok).toBe(true);
    const legacy = parsePluginJson(
      readFileSync(path.join(FIXTURES, "legacy/declarative-sample.json"), "utf8")
    );
    expect(legacy.ok).toBe(true);
    const game = JSON.parse(
      readFileSync(path.join(FIXTURES, "game-sample/manifest.json"), "utf8")
    ) as Record<string, unknown>;
    expect(game["schemaVersion"]).toBe(1);
    expect(game["entry"]).toBe("game.js");
    const entry = readFileSync(path.join(FIXTURES, "v3-ui-notes/ui/index.js"), "utf8");
    expect(entry).toContain('props.kernel.rpc("notes", "list", {})');
    expect(entry).toContain("props.host.storage.set");
  });
});
