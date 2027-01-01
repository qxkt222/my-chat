// tests/plugins/v3-manifest.test.ts — v3 manifest 校验 / 权限词表 / 风险分级 / 沙箱 RPC 白名单（纯函数）。
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_VERSION,
  checkMychatEngine,
  compareVersions,
  isValidRange,
  isValidSemver,
  satisfiesRange,
} from "@/plugins/semver";
import { parseV3Manifest, validateV3Manifest } from "@/plugins/v3/manifest";
import {
  authorizeKernelCall,
  authorizeNetFetch,
  describePermissionRisks,
  isValidHostPermission,
  isValidUiPermission,
  parseKernelToken,
  risksByTier,
} from "@/plugins/v3/permissions";

const FIXTURES = path.resolve(__dirname, "../fixtures/plugins");

function readJson(abs: string): unknown {
  return JSON.parse(readFileSync(abs, "utf8")) as unknown;
}

describe("semver + engines", () => {
  it("SemVer 校验与比较（含预发布）", () => {
    expect(isValidSemver("1.2.3")).toBe(true);
    expect(isValidSemver("1.2.3-rc.1")).toBe(true);
    expect(isValidSemver("1.2")).toBe(false);
    expect(compareVersions("1.2.3", "1.2.4")).toBe(-1);
    expect(compareVersions("1.2.3-rc.1", "1.2.3")).toBe(-1);
    expect(compareVersions("2.0.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });

  it("版本区间：比较符 / ^ / ~ / || / *", () => {
    expect(isValidRange(">=0.6.0 <0.7.0")).toBe(true);
    expect(isValidRange("0.6")).toBe(false);
    expect(satisfiesRange("0.6.0", ">=0.6.0 <0.7.0")).toBe(true);
    expect(satisfiesRange("0.7.0", ">=0.6.0 <0.7.0")).toBe(false);
    expect(satisfiesRange("0.6.5", "^0.6.0")).toBe(true);
    expect(satisfiesRange("0.7.0", "^0.6.0")).toBe(false);
    expect(satisfiesRange("1.9.0", "^1.2.0")).toBe(true);
    expect(satisfiesRange("1.5.0", "~1.2.0")).toBe(false);
    expect(satisfiesRange("0.6.0", "*")).toBe(true);
    expect(satisfiesRange("0.6.0", "<0.5.0 || >=0.6.0")).toBe(true);
  });

  it("checkMychatEngine：0.6.0 满足 >=0.6.0 <0.7.0；0.7+ 的区间不满足", () => {
    expect(APP_VERSION).toBe("0.6.0");
    expect(checkMychatEngine(">=0.6.0 <0.7.0")).toEqual({ ok: true });
    const bad = checkMychatEngine(">=0.7.0");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe("ENGINE_UNSATISFIED");
    const invalid = checkMychatEngine("not-a-range");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.code).toBe("INVALID_MANIFEST");
  });
});

describe("v3 plugin.json 校验", () => {
  it("夹具 v3-ui-notes 合法且规范化（保留 ui.contributes / permissions）", () => {
    const raw = readJson(path.join(FIXTURES, "v3-ui-notes/plugin.json"));
    const res = validateV3Manifest(raw, { files: ["plugin.json", "ui/index.js"] });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.id).toBe("com.example.notes-reader");
    expect(res.manifest.permissions).toEqual(["kernel:notes.read", "storage:kv", "ui:notify"]);
    expect(res.manifest.ui?.entry).toBe("ui/index.js");
    expect(res.manifest.ui?.contributes.panels).toHaveLength(1);
    expect(res.manifest.ui?.contributes.commands[0]?.id).toBe("notes-reader-refresh");
  });

  it("夹具 v3-host-kv：host 半字段与 market 透传", () => {
    const raw = readJson(path.join(FIXTURES, "v3-host-kv/plugin.json"));
    const res = validateV3Manifest(raw, {
      files: [
        "plugin.json",
        "ui/index.js",
        "host/package.json",
        "host/cordis.patch.yml",
        "host/lib/index.js",
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.manifest.host).toEqual({
      bundle: "host",
      permissions: ["storage:domain", "tools:register"],
    });
    expect(res.manifest.market).toEqual({ category: "工具", tags: ["probe"] });
    expect(res.manifest.engines).toEqual({ mychat: ">=0.6.0 <0.7.0", dsh: "0.4.0-rc.2" });
  });

  it("SCHEMA_TOO_NEW：schemaVersion 4 的 plugin.json（夹具）", () => {
    const raw = readJson(path.join(FIXTURES, "v3-schema-too-new/plugin.json"));
    const res = validateV3Manifest(raw);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("SCHEMA_TOO_NEW");
    expect(res.errors[0]).toContain("不支持的 manifest 版本 4");
  });

  it("schemaVersion 非 3（且不大于 3）/ 非对象 → INVALID_MANIFEST", () => {
    const r1 = validateV3Manifest({ schemaVersion: 2, id: "com.example.x" });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.code).toBe("INVALID_MANIFEST");
    const r2 = validateV3Manifest("nope");
    expect(r2.ok).toBe(false);
    const r3 = parseV3Manifest("{not json");
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.code).toBe("INVALID_MANIFEST");
  });

  it("保留 id 与非法令牌：内置面板 id / 命名空间 / 未授予的 host:* 令牌", () => {
    const base = {
      schemaVersion: 3,
      id: "chat",
      name: "X",
      version: "1.0.0",
      engines: { mychat: ">=0.6.0" },
      permissions: [],
    };
    const reserved = validateV3Manifest(base);
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) expect(reserved.code).toBe("RESERVED_ID");
    const ns = validateV3Manifest({ ...base, id: "notes" });
    expect(ns.ok).toBe(false);
    if (!ns.ok) expect(ns.code).toBe("RESERVED_ID");

    for (const bad of [
      "host:fs:appdata/games",
      "host:components",
      "host:app",
      "host:voice",
      "kernel:session",
      "net:fetch:http://example.com",
      "net:fetch:https://example.com/path",
      "unknown:token",
    ]) {
      const res = validateV3Manifest({ ...base, id: "com.example.ok", permissions: [bad] });
      expect(res.ok, `token ${bad} 应被拒`).toBe(false);
      if (!res.ok) expect(res.code).toBe("INVALID_PERMISSION");
    }
  });

  it("合法令牌词表：低/中/高风险 + kernel:<ns>[.read] + net:fetch https origin", () => {
    for (const token of [
      "ui:notify",
      "ui:navigate",
      "storage:kv",
      "settings:kv",
      "host:dialog",
      "host:clipboard",
      "host:opener",
      "net:fetch:https://api.example.com",
      "net:fetch:https://api.example.com:8443",
      "kernel:notes",
      "kernel:notes.read",
      "kernel:gallery.read",
    ]) {
      expect(isValidUiPermission(token), token).toBe(true);
    }
    expect(isValidUiPermission("kernel:notes.write")).toBe(false);
    expect(isValidUiPermission("net:fetch:https://user:pw@api.example.com")).toBe(false);
    expect(isValidHostPermission("tools:register")).toBe(true);
    expect(isValidHostPermission("net:outbound:api.example.com,*.cdn.example.com")).toBe(true);
    expect(isValidHostPermission("net:outbound:")).toBe(false);
    expect(isValidHostPermission("net:outbound:a.com;rm")).toBe(false);
  });

  it("ui.entry 校验：必须在 ui/ 下且存在；host 半要求 host/package.json", () => {
    const raw = readJson(path.join(FIXTURES, "v3-ui-notes/plugin.json"));
    const missingUi = validateV3Manifest(raw, { files: ["plugin.json"] });
    expect(missingUi.ok).toBe(false);
    if (!missingUi.ok) expect(missingUi.errors.join()).toContain("ui.entry 指向的文件不存在");

    const hostRaw = readJson(path.join(FIXTURES, "v3-host-kv/plugin.json"));
    const missingHost = validateV3Manifest(hostRaw, { files: ["plugin.json", "ui/index.js"] });
    expect(missingHost.ok).toBe(false);
    if (!missingHost.ok) expect(missingHost.errors.join()).toContain("host/package.json");

    const badEntry = validateV3Manifest({
      ...(raw as Record<string, unknown>),
      ui: { entry: "../evil.js" },
    });
    expect(badEntry.ok).toBe(false);
  });

  it("engines / 字段长度：缺 engines 或非 https homepage 被拒", () => {
    const raw = readJson(path.join(FIXTURES, "v3-ui-notes/plugin.json")) as Record<string, unknown>;
    const noEngines = validateV3Manifest({ ...raw, engines: undefined });
    expect(noEngines.ok).toBe(false);
    const badHome = validateV3Manifest({ ...raw, homepage: "http://example.com" });
    expect(badHome.ok).toBe(false);
    const longName = validateV3Manifest({ ...raw, name: "x".repeat(81) });
    expect(longName.ok).toBe(false);
  });
});

describe("权限风险分级（安装确认三级）", () => {
  it("describePermissionRisks：低 / 中 / 高（host.bundle + host:<perm>）", () => {
    const risks = describePermissionRisks({
      permissions: [
        "ui:notify",
        "storage:kv",
        "kernel:notes.read",
        "host:dialog",
        "net:fetch:https://api.example.com",
      ],
      host: { permissions: ["storage:domain", "tools:register"] },
    });
    const grouped = risksByTier(risks);
    expect(grouped.low).toEqual(["ui:notify", "storage:kv"]);
    expect(grouped.medium).toEqual([
      "kernel:notes.read",
      "host:dialog",
      "net:fetch:https://api.example.com",
    ]);
    expect(grouped.high).toEqual(["host.bundle", "host:storage:domain", "host:tools:register"]);
  });

  it("无 host 半时没有 high 级", () => {
    const risks = describePermissionRisks({ permissions: ["ui:notify"] });
    expect(risks).toEqual([{ tier: "low", token: "ui:notify" }]);
  });
});

describe("沙箱 RPC 白名单裁决", () => {
  it("kernel:<ns>（write）放行任意方法；kernel:<ns>.read 只放行只读方法", () => {
    expect(authorizeKernelCall(["kernel:notes"], "notes", "create")).toEqual({
      allowed: true,
      level: "write",
    });
    expect(authorizeKernelCall(["kernel:notes.read"], "notes", "list")).toEqual({
      allowed: true,
      level: "read",
    });
    const writeDenied = authorizeKernelCall(["kernel:notes.read"], "notes", "create");
    expect(writeDenied.allowed).toBe(false);
    if (!writeDenied.allowed) expect(writeDenied.reason).toBe("read-only");
  });

  it("未声明 ns / 非 my-chat 命名空间被拒", () => {
    const undeclared = authorizeKernelCall(["kernel:notes.read"], "providers", "listRoutes");
    expect(undeclared.allowed).toBe(false);
    if (!undeclared.allowed) expect(undeclared.reason).toBe("namespace-not-declared");
    const dsh = authorizeKernelCall(["kernel:notes"], "session", "list");
    expect(dsh.allowed).toBe(false);
    if (!dsh.allowed) expect(dsh.reason).toBe("invalid-namespace");
    expect(authorizeKernelCall(["kernel:notes", "kernel:notes.read"], "notes", "create")).toEqual({
      allowed: true,
      level: "write",
    });
  });

  it("parseKernelToken 解析", () => {
    expect(parseKernelToken("kernel:notes")).toEqual({ ns: "notes", level: "write" });
    expect(parseKernelToken("kernel:notes.read")).toEqual({ ns: "notes", level: "read" });
    expect(parseKernelToken("kernel:")).toBeNull();
    expect(parseKernelToken("kernel:a.b")).toBeNull();
    expect(parseKernelToken("ui:notify")).toBeNull();
  });

  it("net:fetch:<origin>：仅 https 且 origin 精确匹配", () => {
    expect(
      authorizeNetFetch(["net:fetch:https://api.example.com"], "https://api.example.com/v1/x")
    ).toEqual({
      allowed: true,
      origin: "https://api.example.com",
    });
    const other = authorizeNetFetch(
      ["net:fetch:https://api.example.com"],
      "https://evil.example.com/x"
    );
    expect(other.allowed).toBe(false);
    if (!other.allowed) expect(other.origin).toBe("https://evil.example.com");
    const http = authorizeNetFetch(
      ["net:fetch:http://api.example.com"],
      "http://api.example.com/x"
    );
    expect(http.allowed).toBe(false);
    const port = authorizeNetFetch(
      ["net:fetch:https://api.example.com:8443"],
      "https://api.example.com:8443/x"
    );
    expect(port.allowed).toBe(true);
    const portMismatch = authorizeNetFetch(
      ["net:fetch:https://api.example.com"],
      "https://api.example.com:8443/x"
    );
    expect(portMismatch.allowed).toBe(false);
  });
});
