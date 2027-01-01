// src/panels/mcp/mcp.logic.test.ts — MCP 面板纯函数 + 归一器测试（W8-F；node 环境）。
// 覆盖：env 引用/掩码展示（绝不回显明文）/ 工具名与策略矩阵 / 授权过期 / lite 白名单生效 / 运行状态文案 /
// 决策预览 / 服务器草稿校验与载荷 / wire 返回归一 / 错误码映射 / i18n 分片完整性。

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mcpV6Messages } from "@/lib/i18n/v6/mcp";
import {
  describeRpcError,
  normalizeAuditList,
  normalizeEvaluate,
  normalizeGrantList,
  normalizeLiteLists,
  normalizeManagerList,
  normalizeManagerProbe,
  normalizePolicyList,
  normalizeServerList,
  normalizeServerRecord,
} from "./api";
import { createMcpT } from "./i18n";
import {
  AUDIT_LIMIT,
  BLOCKED_ENV_KEYS,
  MAX_GRANT_MINUTES,
  auditServerLabel,
  buildEnvPayload,
  describeEnvValue,
  describeEvaluate,
  describeManagerStatus,
  draftErrorText,
  draftFromServer,
  draftToServerPayload,
  emptyServerDraft,
  envDisplayRows,
  errorMessageKey,
  findManagerServer,
  formatAuditTime,
  formatDateTime,
  grantState,
  grantToolLabel,
  isBlockedEnvKey,
  isGenericErrorKey,
  isKernelUsable,
  isSchemaTooNew,
  isValidGrantMinutes,
  liteCellState,
  liteEffective,
  liteRows,
  mcpToolName,
  newEnvRow,
  parseArgsText,
  policyActionOf,
  policyRows,
  probeToolNames,
  toolDisplayName,
  validateServerDraft,
} from "./logic";
import type { GrantRecord, LiteLists, McpServerRecord } from "./types";

const t = createMcpT({ locale: "zh-CN", t: (key) => key });
const tEn = createMcpT({ locale: "en", t: (key) => key });

function server(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    id: "mcp-1",
    name: "filesystem",
    serverName: "filesystem",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "D:\\docs"],
    env: { API_KEY: "@@secret:MYCHAT_MCP_MCP_1_API_KEY", EMPTY: "" },
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    legacy: null,
    ...overrides,
  };
}

describe("env 展示：只暴露凭据引用与掩码", () => {
  it("describeEnvValue：@@secret:REF 与 ${credential:REF} → ref；空串 → empty；其它任何值 → hidden", () => {
    expect(describeEnvValue("@@secret:MYCHAT_MCP_MCP_1_API_KEY")).toEqual({
      kind: "ref",
      ref: "MYCHAT_MCP_MCP_1_API_KEY",
    });
    expect(describeEnvValue("${credential:MYCHAT_MCP_X_TOKEN}")).toEqual({
      kind: "ref",
      ref: "MYCHAT_MCP_X_TOKEN",
    });
    expect(describeEnvValue("")).toEqual({ kind: "empty", ref: null });
    expect(describeEnvValue("sk-plaintext-secret")).toEqual({ kind: "hidden", ref: null });
    expect(describeEnvValue("@@secret:")).toEqual({ kind: "hidden", ref: null });
    expect(describeEnvValue("${credential:}")).toEqual({ kind: "hidden", ref: null });
  });

  it("envDisplayRows 按变量名排序且只含引用/掩码形态（不含明文）", () => {
    const rows = envDisplayRows(
      server({
        env: { ZED: "@@secret:REF_Z", API_KEY: "@@secret:REF_A", EMPTY: "", RAW: "sk-leak-me" },
      })
    );
    expect(rows.map((r) => r.key)).toEqual(["API_KEY", "EMPTY", "RAW", "ZED"]);
    expect(rows[0]?.display).toEqual({ kind: "ref", ref: "REF_A" });
    expect(rows[1]?.display).toEqual({ kind: "empty", ref: null });
    expect(rows[2]?.display).toEqual({ kind: "hidden", ref: null });
    expect(JSON.stringify(rows)).not.toContain("sk-leak-me");
  });

  it("isBlockedEnvKey：高危变量大小写不敏感、DYLD_ 前缀均拦截；普通变量放行", () => {
    expect(BLOCKED_ENV_KEYS).toContain("PATH");
    expect(isBlockedEnvKey("PATH")).toBe(true);
    expect(isBlockedEnvKey("path")).toBe(true);
    expect(isBlockedEnvKey("Node_Options")).toBe(true);
    expect(isBlockedEnvKey("DYLD_INSERT_LIBRARIES")).toBe(true);
    expect(isBlockedEnvKey("DYLD")).toBe(false);
    expect(isBlockedEnvKey("API_KEY")).toBe(false);
    expect(isBlockedEnvKey("MY_PATH")).toBe(false);
  });
});

describe("工具名 / 策略矩阵", () => {
  it("mcpToolName / toolDisplayName：mcp__<serverName>__<tool>；通配符显示为 server/*", () => {
    expect(mcpToolName("filesystem", "read_file")).toBe("mcp__filesystem__read_file");
    expect(toolDisplayName("filesystem", "read_file")).toBe("mcp__filesystem__read_file");
    expect(toolDisplayName("filesystem", "*")).toBe("filesystem/*");
  });

  it("policyRows：首行通配符 *，随后 探测工具 ∪ 已有策略工具（去重排序）；policyActionOf 取值", () => {
    const policies = [
      { serverId: "mcp-1", tool: "*", action: "ask" },
      { serverId: "mcp-1", tool: "echo", action: "allow" },
      { serverId: "mcp-1", tool: "zz_legacy", action: "deny" },
      { serverId: "mcp-2", tool: "other", action: "allow" },
    ];
    expect(policyActionOf(policies, "mcp-1", "echo")).toBe("allow");
    expect(policyActionOf(policies, "mcp-1", "missing")).toBeNull();
    const rows = policyRows("mcp-1", ["read_file", "echo", "*"], policies);
    expect(rows).toEqual([
      { tool: "*", wildcard: true, action: "ask" },
      { tool: "echo", wildcard: false, action: "allow" },
      { tool: "read_file", wildcard: false, action: null },
      { tool: "zz_legacy", wildcard: false, action: "deny" },
    ]);
    expect(policyRows("mcp-9", [], [])).toEqual([{ tool: "*", wildcard: true, action: null }]);
  });
});

describe("授权（grants）与过期", () => {
  const now = 1_800_000_000;
  function grant(overrides: Partial<GrantRecord>): GrantRecord {
    return { serverId: "mcp-1", tool: "echo", expiresAt: 0, oneTime: false, ...overrides };
  }

  it("grantState：一次性 / 永久 / 已过期 / 临时（过期时间与剩余分钟向上取整）", () => {
    expect(grantState(grant({ expiresAt: 0, oneTime: true }), now)).toEqual({
      kind: "oneTime",
      expiresAtMs: null,
      remainingMinutes: null,
    });
    expect(grantState(grant({ expiresAt: 0, oneTime: false }), now)).toEqual({
      kind: "permanent",
      expiresAtMs: null,
      remainingMinutes: null,
    });
    expect(grantState(grant({ expiresAt: now - 5 }), now)).toEqual({
      kind: "expired",
      expiresAtMs: (now - 5) * 1000,
      remainingMinutes: 0,
    });
    expect(grantState(grant({ expiresAt: now }), now).kind).toBe("expired");
    expect(grantState(grant({ expiresAt: now + 600 }), now)).toEqual({
      kind: "temporary",
      expiresAtMs: (now + 600) * 1000,
      remainingMinutes: 10,
    });
    expect(grantState(grant({ expiresAt: now + 601 }), now).remainingMinutes).toBe(11);
  });

  it("isValidGrantMinutes 与内核一致：0..525600 的整数（0=永久）", () => {
    expect(MAX_GRANT_MINUTES).toBe(525_600);
    expect(isValidGrantMinutes(0)).toBe(true);
    expect(isValidGrantMinutes(1)).toBe(true);
    expect(isValidGrantMinutes(525_600)).toBe(true);
    expect(isValidGrantMinutes(-1)).toBe(false);
    expect(isValidGrantMinutes(525_601)).toBe(false);
    expect(isValidGrantMinutes(1.5)).toBe(false);
    expect(isValidGrantMinutes(Number.NaN)).toBe(false);
    expect(isValidGrantMinutes(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("时间格式化（本地时区）：formatDateTime / formatAuditTime", () => {
    const ms = new Date(2026, 0, 2, 3, 4, 5).getTime();
    expect(formatDateTime(ms)).toBe("2026-01-02 03:04");
    expect(formatAuditTime(Math.floor(ms / 1000))).toBe("2026-01-02 03:04:05");
    expect(formatDateTime(0)).toBe("");
    expect(formatAuditTime(Number.NaN)).toBe("");
    expect(grantToolLabel("*")).toBe("*");
    expect(grantToolLabel("echo")).toBe("echo");
  });
});

describe("对话（lite）白名单", () => {
  const lists: LiteLists = {
    allows: [
      { serverId: "mcp-1", tool: "echo" },
      { serverId: "mcp-1", tool: "*" },
      { serverId: "mcp-2", tool: "other" },
    ],
    excludes: [{ serverId: "mcp-1", tool: "danger" }],
  };

  it("liteCellState：allow / exclude 墓碑 / unset（按 serverId 隔离）", () => {
    expect(liteCellState(lists, "mcp-1", "echo")).toBe("allow");
    expect(liteCellState(lists, "mcp-1", "*")).toBe("allow");
    expect(liteCellState(lists, "mcp-1", "danger")).toBe("exclude");
    expect(liteCellState(lists, "mcp-1", "read_file")).toBe("unset");
    expect(liteCellState(lists, "mcp-2", "echo")).toBe("unset");
  });

  it("liteEffective 镜像内核 isLiteAllowed：显式排除（工具或 *）优先，其次工具或 * 允许", () => {
    expect(liteEffective(lists, "mcp-1", "echo")).toBe(true);
    expect(liteEffective(lists, "mcp-1", "read_file")).toBe(true); // * 允许
    expect(liteEffective(lists, "mcp-1", "danger")).toBe(false); // 墓碑排除优先于 *
    expect(liteEffective(lists, "mcp-2", "other")).toBe(true);
    expect(liteEffective(lists, "mcp-2", "echo")).toBe(false);
  });

  it("liteRows：首行 * + 探测工具 ∪ 白名单工具（去重排序，含墓碑工具）", () => {
    const rows = liteRows("mcp-1", ["read_file", "echo"], lists);
    expect(rows).toEqual([
      { tool: "*", wildcard: true, state: "allow", effective: true },
      { tool: "danger", wildcard: false, state: "exclude", effective: false },
      { tool: "echo", wildcard: false, state: "allow", effective: true },
      { tool: "read_file", wildcard: false, state: "unset", effective: true },
    ]);
    expect(liteRows("mcp-9", [], { allows: [], excludes: [] })).toEqual([
      { tool: "*", wildcard: true, state: "unset", effective: false },
    ]);
  });
});

describe("mcpManager 运行状态文案 / 探测 / 决策预览", () => {
  it("describeManagerStatus 覆盖 connected/connecting/reconnecting/failed/waiting-*/disabled/closed/未知/null", () => {
    const base = {
      toolCount: null,
      lastError: null,
      reason: null,
      attempt: null,
      maxAttempts: null,
      nextRetryAtMs: null,
    };
    expect(describeManagerStatus({ ...base, state: "connected", toolCount: 3 }, t)).toEqual({
      label: "已连接（3 个工具）",
      tone: "success",
      lastError: null,
    });
    expect(describeManagerStatus({ ...base, state: "connecting" }, t).label).toBe("连接中…");
    expect(
      describeManagerStatus(
        { ...base, state: "reconnecting", attempt: 2, lastError: "401 Unauthorized" },
        t
      )
    ).toEqual({
      label: "重连中（第 2 次）",
      tone: "warning",
      lastError: "401 Unauthorized",
    });
    const failed = describeManagerStatus(
      { ...base, state: "failed", reason: "gave-up", lastError: "auth failed" },
      t
    );
    expect(failed).toEqual({ label: "连接失败", tone: "danger", lastError: "auth failed" });
    expect(
      describeManagerStatus({ ...base, state: "waiting-credentials", lastError: "missing" }, t)
        .label
    ).toBe("等待凭据");
    expect(
      describeManagerStatus({ ...base, state: "waiting-authorization", lastError: "expired" }, t)
        .label
    ).toBe("等待授权");
    expect(describeManagerStatus({ ...base, state: "disabled" }, t).tone).toBe("neutral");
    expect(describeManagerStatus({ ...base, state: "closed" }, t).label).toBe("已关闭");
    expect(describeManagerStatus({ ...base, state: "mystery" }, t)).toEqual({
      label: "未知状态（mystery）",
      tone: "neutral",
      lastError: null,
    });
    expect(describeManagerStatus(null, t).tone).toBe("neutral");
    expect(
      describeManagerStatus({ ...base, state: "failed", lastError: "" }, t).lastError
    ).toBeNull();
    expect(describeManagerStatus({ ...base, state: "connected", toolCount: 0 }, tEn).label).toBe(
      "Connected (0 tools)"
    );
  });

  it("findManagerServer / probeToolNames", () => {
    const list = normalizeManagerList({
      available: true,
      servers: [{ name: "a", status: { state: "connected", toolCount: 1 } }],
    });
    expect(findManagerServer(list, "a")?.name).toBe("a");
    expect(findManagerServer(list, "b")).toBeNull();
    expect(findManagerServer(null, "a")).toBeNull();
    expect(probeToolNames(null)).toEqual([]);
    expect(probeToolNames({ ok: false, stage: "connect", message: "x", durationMs: 1 })).toEqual(
      []
    );
    expect(
      probeToolNames({
        ok: true,
        toolNames: ["echo", "read"],
        truncated: false,
        serverInfo: null,
        durationMs: 1,
      })
    ).toEqual(["echo", "read"]);
  });

  it("describeEvaluate：not-mcp / 策略来源 / 授权来源 / 未配置 serverName 追加提示", () => {
    expect(
      describeEvaluate(t, {
        isMcp: false,
        decision: "not-mcp",
        viaGrant: false,
        serverName: null,
        serverId: null,
        serverNameKnown: false,
        tool: null,
      })
    ).toBe("不是 MCP 工具（非 mcp__ 前缀）");
    expect(
      describeEvaluate(t, {
        isMcp: true,
        decision: "allow",
        viaGrant: true,
        serverName: "filesystem",
        serverId: "mcp-1",
        serverNameKnown: true,
        tool: "echo",
      })
    ).toBe("裁决：allow（来自授权）");
    expect(
      describeEvaluate(t, {
        isMcp: true,
        decision: "ask",
        viaGrant: false,
        serverName: "ghost",
        serverId: "ghost",
        serverNameKnown: false,
        tool: "x",
      })
    ).toBe("裁决：ask（来自策略） （serverName 未配置）");
    expect(
      describeEvaluate(tEn, {
        isMcp: true,
        decision: "deny",
        viaGrant: false,
        serverName: "s",
        serverId: "s",
        serverNameKnown: true,
        tool: "t",
      })
    ).toBe("Decision: deny (via policy)");
  });
});

describe("服务器草稿：编辑 / 校验 / 载荷", () => {
  it("draftFromServer：已有 env 只携带存储标记（值输入框为空），按变量名排序；args 每行一个", () => {
    const draft = draftFromServer(server());
    expect(draft.id).toBe("mcp-1");
    expect(draft.name).toBe("filesystem");
    expect(draft.serverName).toBe("filesystem");
    expect(draft.argsText).toBe("-y\n@modelcontextprotocol/server-filesystem\nD:\\docs");
    expect(draft.enabled).toBe(true);
    expect(draft.envRows.map((r) => ({ key: r.key, stored: r.stored, value: r.value }))).toEqual([
      { key: "API_KEY", stored: "@@secret:MYCHAT_MCP_MCP_1_API_KEY", value: "" },
      { key: "EMPTY", stored: "", value: "" },
    ]);
  });

  it("buildEnvPayload：已有行留空=保持原标记；填新值=覆盖；新行空值忽略；新行有值提交", () => {
    const rows = [
      newEnvRow("API_KEY", "@@secret:MYCHAT_MCP_MCP_1_API_KEY", ""),
      newEnvRow("EMPTY", "", ""),
      newEnvRow("OVERRIDDEN", "@@secret:OLD_REF", "new-secret-value"),
      newEnvRow("TEMPLATE", "@@secret:OLD_REF", "${credential:MY_NEW_REF}"),
      newEnvRow("NEW_VAR", null, "plain-new"),
      newEnvRow("BLANK_NEW", null, ""),
      newEnvRow("", null, ""),
    ];
    expect(buildEnvPayload(rows)).toEqual({
      API_KEY: "@@secret:MYCHAT_MCP_MCP_1_API_KEY",
      EMPTY: "",
      OVERRIDDEN: "new-secret-value",
      TEMPLATE: "${credential:MY_NEW_REF}",
      NEW_VAR: "plain-new",
    });
  });

  it("parseArgsText：每行一个参数；trim 并忽略空行", () => {
    expect(parseArgsText(" -y \n\n server \r\nD:\\docs ")).toEqual(["-y", "server", "D:\\docs"]);
    expect(parseArgsText("")).toEqual([]);
  });

  it("validateServerDraft：名称/命令必填；serverName 语法；env 空键、重复、高危变量", () => {
    expect(validateServerDraft({ ...emptyServerDraft(), name: "ok", command: "node" })).toEqual({});
    expect(validateServerDraft(emptyServerDraft())).toEqual({
      name: "panel.mcp.servers.form.errName",
      command: "panel.mcp.servers.form.errCommand",
    });
    expect(
      validateServerDraft({
        ...emptyServerDraft(),
        name: "ok",
        command: "node",
        serverName: "bad name!",
      })
    ).toEqual({ serverName: "panel.mcp.servers.form.errServerName" });
    expect(
      validateServerDraft({
        ...emptyServerDraft(),
        name: "ok",
        command: "node",
        serverName: "a".repeat(33),
      })
    ).toEqual({ serverName: "panel.mcp.servers.form.errServerName" });
    expect(
      validateServerDraft({
        ...emptyServerDraft(),
        name: "ok",
        command: "node",
        serverName: "fs_1-A",
      })
    ).toEqual({});
    // 新行有值但无键
    expect(
      validateServerDraft({
        ...emptyServerDraft(),
        name: "ok",
        command: "node",
        envRows: [newEnvRow("", null, "secret")],
      })
    ).toEqual({ env: { key: "panel.mcp.servers.form.errEnvKey" } });
    // 重复键
    expect(
      validateServerDraft({
        ...emptyServerDraft(),
        name: "ok",
        command: "node",
        envRows: [newEnvRow("A", null, "1"), newEnvRow("A", null, "2")],
      })
    ).toEqual({ env: { key: "panel.mcp.servers.form.errEnvDup", vars: { name: "A" } } });
    // 高危变量（大小写不敏感）
    expect(
      validateServerDraft({
        ...emptyServerDraft(),
        name: "ok",
        command: "node",
        envRows: [newEnvRow("path", null, "x")],
      })
    ).toEqual({ env: { key: "panel.mcp.servers.form.errEnvBlocked", vars: { name: "path" } } });
    // 空白新行忽略
    expect(
      validateServerDraft({
        ...emptyServerDraft(),
        name: "ok",
        command: "node",
        envRows: [newEnvRow("", null, "")],
      })
    ).toEqual({});
    // draftErrorText 渲染错误文案
    expect(
      draftErrorText(t, { key: "panel.mcp.servers.form.errEnvDup", vars: { name: "A" } })
    ).toBe("环境变量名重复：A");
  });

  it("draftToServerPayload：新建不带 id、serverName 留空不传；编辑带 id 与 serverName；env 原样交由内核", () => {
    const created = draftToServerPayload({
      id: null,
      name: "  filesystem  ",
      serverName: "",
      command: " npx ",
      argsText: "-y\nserver",
      envRows: [newEnvRow("API_KEY", null, "sk-plain")],
      enabled: true,
    });
    expect(created).toEqual({
      name: "filesystem",
      command: "npx",
      args: ["-y", "server"],
      env: { API_KEY: "sk-plain" },
      enabled: true,
    });
    expect("id" in created).toBe(false);
    expect("serverName" in created).toBe(false);

    const edited = draftToServerPayload({
      ...draftFromServer(server()),
      name: "filesystem-renamed",
      serverName: "fs-2",
      enabled: false,
    });
    expect(edited).toEqual({
      id: "mcp-1",
      name: "filesystem-renamed",
      serverName: "fs-2",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "D:\\docs"],
      env: { API_KEY: "@@secret:MYCHAT_MCP_MCP_1_API_KEY", EMPTY: "" },
      enabled: false,
    });
  });
});

describe("wire 返回归一器（宽容任意 JSON）", () => {
  it("normalizeServerRecord / normalizeServerList：env 非字符串值归一为空串；legacy 仅对象保留；缺 id 丢弃", () => {
    expect(normalizeServerRecord(null)).toBeNull();
    expect(normalizeServerRecord({ name: "x" })).toBeNull();
    const record = normalizeServerRecord({
      id: "mcp-1",
      name: "fs",
      serverName: "fs",
      transport: "stdio",
      command: "npx",
      args: ["-y", 3],
      env: { A: "@@secret:R", B: 42 },
      enabled: true,
      legacy: { old: 1 },
    });
    expect(record).toMatchObject({
      id: "mcp-1",
      args: ["-y"],
      env: { A: "@@secret:R", B: "" },
      enabled: true,
      legacy: { old: 1 },
      createdAt: "",
    });
    expect(normalizeServerList([record, null, "junk"])).toHaveLength(1);
    expect(normalizeServerList("junk")).toEqual([]);
  });

  it("normalizePolicyList / normalizeGrantList / normalizeLiteLists / normalizeAuditList", () => {
    expect(
      normalizePolicyList([
        { serverId: "s", tool: "*", action: "ask" },
        { serverId: "", tool: "x", action: "allow" },
        null,
      ])
    ).toEqual([{ serverId: "s", tool: "*", action: "ask" }]);
    expect(
      normalizeGrantList([
        { serverId: "s", tool: "echo", expiresAt: 0, oneTime: true },
        { serverId: "s", tool: "x" },
      ])
    ).toEqual([
      { serverId: "s", tool: "echo", expiresAt: 0, oneTime: true },
      { serverId: "s", tool: "x", expiresAt: 0, oneTime: false },
    ]);
    expect(
      normalizeLiteLists({
        allows: [{ serverId: "s", tool: "echo" }, null],
        excludes: [{ serverId: "s", tool: "bad" }],
      })
    ).toEqual({
      allows: [{ serverId: "s", tool: "echo" }],
      excludes: [{ serverId: "s", tool: "bad" }],
    });
    expect(normalizeLiteLists(null)).toEqual({ allows: [], excludes: [] });
    const audit = normalizeAuditList([
      {
        ts: 10,
        serverId: "s",
        serverName: "fs",
        tool: "mcp__fs__echo",
        argsPreview: '{"k":"***"}',
        ok: true,
      },
      { ts: 9, serverId: "s", tool: "t", ok: false },
    ]);
    expect(audit).toEqual([
      {
        ts: 10,
        serverId: "s",
        serverName: "fs",
        tool: "mcp__fs__echo",
        argsPreview: '{"k":"***"}',
        ok: true,
      },
      { ts: 9, serverId: "s", serverName: "", tool: "t", argsPreview: "", ok: false },
    ]);
    const first = audit[0];
    const second = audit[1];
    expect(first !== undefined ? auditServerLabel(first) : "").toBe("fs");
    expect(second !== undefined ? auditServerLabel(second) : "").toBe("s");
  });

  it("normalizeManagerList / normalizeManagerProbe：运行状态、探测成功/失败/不可用", () => {
    const list = normalizeManagerList({
      available: true,
      servers: [
        {
          name: "fs",
          configured: true,
          status: { state: "connected", toolCount: 2, connectedAt: 5 },
          authorization: { phase: "failed", lastError: "denied" },
        },
        { configured: true },
      ],
    });
    expect(list.available).toBe(true);
    expect(list.servers).toEqual([
      {
        name: "fs",
        configured: true,
        status: {
          state: "connected",
          toolCount: 2,
          lastError: null,
          reason: null,
          attempt: null,
          maxAttempts: null,
          nextRetryAtMs: null,
        },
        authPhase: "failed",
        authError: "denied",
      },
    ]);
    expect(normalizeManagerList(null)).toEqual({ available: false, servers: [], error: null });

    expect(
      normalizeManagerProbe({
        available: true,
        result: {
          ok: true,
          serverInfo: { name: "stub", version: "1.0" },
          toolNames: ["echo", 7],
          truncated: true,
          durationMs: 12,
          closeConfirmed: true,
        },
      })
    ).toEqual({
      available: true,
      error: null,
      outcome: {
        ok: true,
        toolNames: ["echo"],
        truncated: true,
        serverInfo: { name: "stub", version: "1.0" },
        durationMs: 12,
      },
    });
    expect(
      normalizeManagerProbe({
        available: true,
        result: { ok: false, stage: "connect", message: "401", durationMs: 3 },
      })
    ).toEqual({
      available: true,
      error: null,
      outcome: { ok: false, stage: "connect", message: "401", durationMs: 3 },
    });
    expect(
      normalizeManagerProbe({ available: false, error: "mcpManager service is not available" })
    ).toEqual({
      available: false,
      outcome: null,
      error: "mcpManager service is not available",
    });
  });

  it("normalizeEvaluate / describeRpcError", () => {
    expect(
      normalizeEvaluate({
        isMcp: true,
        serverName: "fs",
        serverId: "mcp-1",
        serverNameKnown: true,
        tool: "echo",
        decision: "allow",
        viaGrant: true,
      })
    ).toEqual({
      isMcp: true,
      decision: "allow",
      viaGrant: true,
      serverName: "fs",
      serverId: "mcp-1",
      serverNameKnown: true,
      tool: "echo",
    });
    expect(normalizeEvaluate({ isMcp: false, decision: "not-mcp" })).toEqual({
      isMcp: false,
      decision: "not-mcp",
      viaGrant: false,
      serverName: null,
      serverId: null,
      serverNameKnown: false,
      tool: null,
    });
    expect(describeRpcError({ code: "mcp/conflict", message: "taken" })).toEqual({
      code: "mcp/conflict",
      message: "taken",
    });
    expect(describeRpcError(new Error("boom"))).toEqual({ code: "", message: "boom" });
    expect(describeRpcError("plain")).toEqual({ code: "", message: "plain" });
  });
});

describe("错误码映射", () => {
  it("errorMessageKey 覆盖 mcp/* 与内核不可用码、SCHEMA_TOO_NEW；未知码落 generic", () => {
    expect(errorMessageKey("mcp/invalid-argument")).toBe("panel.mcp.err.invalidArgument");
    expect(errorMessageKey("mcp/conflict")).toBe("panel.mcp.err.conflict");
    expect(errorMessageKey("mcp/not-found")).toBe("panel.mcp.err.notFound");
    expect(errorMessageKey("mcp/credentials-unavailable")).toBe(
      "panel.mcp.err.credentialsUnavailable"
    );
    expect(errorMessageKey("mcp/storage-unavailable")).toBe("panel.mcp.err.storageUnavailable");
    expect(errorMessageKey("SCHEMA_TOO_NEW")).toBe("panel.mcp.err.schemaTooNew");
    expect(errorMessageKey("kernel/not-ready")).toBe("panel.mcp.err.kernelUnavailable");
    expect(errorMessageKey("whatever")).toBe("panel.mcp.err.generic");
    expect(isGenericErrorKey("panel.mcp.err.generic")).toBe(true);
    expect(isGenericErrorKey("panel.mcp.err.conflict")).toBe(false);
  });

  it("isSchemaTooNew / isKernelUsable", () => {
    expect(isSchemaTooNew("SCHEMA_TOO_NEW")).toBe(true);
    expect(isSchemaTooNew("storage/schema-too-new")).toBe(true);
    expect(isSchemaTooNew("mcp/conflict")).toBe(false);
    expect(isKernelUsable("ready")).toBe(true);
    expect(isKernelUsable("degraded")).toBe(true);
    expect(isKernelUsable("connecting")).toBe(false);
    expect(isKernelUsable("down")).toBe(false);
    expect(AUDIT_LIMIT).toBe(500);
  });
});

describe("mcp i18n 分片", () => {
  it("分片每个条目 zh 与 en 非空；所有 key 以 panel.mcp. 开头", () => {
    const keys = Object.keys(mcpV6Messages);
    expect(keys.length).toBeGreaterThan(140);
    for (const key of keys) {
      expect(key.startsWith("panel.mcp."), key).toBe(true);
      const entry = mcpV6Messages[key];
      expect(entry?.zh.length ?? 0, key).toBeGreaterThan(0);
      expect(entry?.en.length ?? 0, key).toBeGreaterThan(0);
    }
  });

  it("面板源码里引用的 panel.mcp.* key 全部在分片中有定义（含错误码映射表与状态映射）", () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter(
      (name) => /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)
    );
    const used = new Set<string>();
    for (const file of files) {
      const src = readFileSync(path.join(dir, file), "utf8");
      for (const match of src.matchAll(/"(panel\.mcp\.[A-Za-z0-9_.]+)"/g)) {
        used.add(match[1] ?? "");
      }
    }
    expect(used.size).toBeGreaterThan(100);
    for (const key of used) {
      expect(mcpV6Messages[key], `missing key ${key}`).toBeDefined();
    }
  });
});
