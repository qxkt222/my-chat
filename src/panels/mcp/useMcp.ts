// panels/mcp/useMcp.ts — MCP 面板控制器（W8-F）：boot 三态 / 内核连接态 / 服务器 CRUD / 工具探测 /
// 策略矩阵 / 授权 / 对话白名单 / 审计 / 决策预览。
// 视图组件（McpPanel 与各 Tab）只读本 hook 的返回值并回调动作；所有内核访问只经 PanelProps.kernel。
// 约定：effect 体内不直接同步 setState；loading/派生状态由已有 state 计算得出。

import { useCallback, useEffect, useMemo, useState } from "react";
import type { KernelConnState } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createMcpT, type McpT } from "./i18n";
import * as logic from "./logic";
import type {
  AuditRecord,
  EnvRowDraft,
  EvaluateResult,
  GrantRecord,
  LiteLists,
  ManagerListResult,
  McpErrorInfo,
  McpNotice,
  McpServerRecord,
  PolicyRecord,
  ProbeCacheEntry,
  ServerDraft,
  ServerDraftErrors,
} from "./types";

export type McpTab = "servers" | "tools" | "grants" | "lite" | "audit";

const VALID_TABS: readonly McpTab[] = ["servers", "tools", "grants", "lite", "audit"];

export interface McpBootState {
  state: "loading" | "ready" | "error";
  error: McpErrorInfo | null;
}

export interface EvalState {
  status: "idle" | "busy" | "done" | "error";
  toolName: string;
  text: string;
  result: EvaluateResult | null;
}

export interface McpController {
  t: McpT;
  kernelState: KernelConnState;
  kernelUsable: boolean;
  tab: McpTab;
  setTab: (tab: McpTab) => void;
  boot: McpBootState;
  servers: McpServerRecord[];
  policies: PolicyRecord[];
  grants: GrantRecord[];
  lite: LiteLists;
  audit: AuditRecord[];
  manager: ManagerListResult | null;
  readOnly: boolean;
  notice: McpNotice | null;
  busy: boolean;
  pendingDelete: string | null;
  reconnecting: string | null;
  probes: Record<string, ProbeCacheEntry>;
  activeServerId: string | null;
  activeServer: McpServerRecord | null;
  activeTools: string[];
  policyRowList: logic.PolicyRow[];
  liteRowList: logic.LiteRow[];
  evalState: EvalState;
  editor: ServerDraft | null;
  editorErrors: ServerDraftErrors;
  retryKernel: () => void;
  refresh: () => void;
  selectServer: (id: string) => void;
  openNewServer: () => void;
  openEditServer: (server: McpServerRecord) => void;
  closeEditor: () => void;
  patchServerDraft: (patch: Partial<ServerDraft>) => void;
  addEnvRow: () => void;
  removeEnvRow: (uid: string) => void;
  patchEnvRow: (uid: string, patch: Partial<EnvRowDraft>) => void;
  saveServer: () => void;
  toggleServerEnabled: (server: McpServerRecord) => void;
  askDeleteServer: (id: string) => void;
  cancelDeleteServer: () => void;
  confirmDeleteServer: (server: McpServerRecord) => void;
  reconnectServer: (server: McpServerRecord) => void;
  probeServer: (server: McpServerRecord) => void;
  applyPolicy: (
    serverId: string,
    serverName: string,
    tool: string,
    action: "allow" | "ask" | "deny" | "clear"
  ) => void;
  addGrant: (
    serverId: string,
    serverName: string,
    tool: string,
    minutesText: string,
    mode: "grant" | "once"
  ) => void;
  revokeGrant: (serverId: string, serverName: string, tool: string) => void;
  setLite: (serverId: string, tool: string, allowed: boolean) => void;
  runEvaluate: (toolName: string) => void;
  refreshAudit: () => void;
}

function tabFromParams(params: URLSearchParams): McpTab {
  const raw = params.get("tab");
  if (raw !== null && (VALID_TABS as readonly string[]).includes(raw)) return raw as McpTab;
  return "servers";
}

const INITIAL_BOOT: McpBootState = { state: "loading", error: null };
const EMPTY_LITE: LiteLists = { allows: [], excludes: [] };
const INITIAL_EVAL: EvalState = { status: "idle", toolName: "", text: "", result: null };

export function useMcp(props: PanelProps): McpController {
  const { kernel, i18n, params } = props;
  const t = useMemo<McpT>(() => createMcpT(i18n), [i18n]);

  const [kernelState, setKernelState] = useState<KernelConnState>(() => kernel.status().state);
  const kernelUsable = logic.isKernelUsable(kernelState);

  const [tab, setTabState] = useState<McpTab>(() => tabFromParams(params));
  const [boot, setBoot] = useState<McpBootState>(INITIAL_BOOT);
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [policies, setPolicies] = useState<PolicyRecord[]>([]);
  const [grants, setGrants] = useState<GrantRecord[]>([]);
  const [lite, setLite] = useState<LiteLists>(EMPTY_LITE);
  const [audit, setAudit] = useState<AuditRecord[]>([]);
  const [manager, setManager] = useState<ManagerListResult | null>(null);
  const [readOnly, setReadOnly] = useState(false);

  const [notice, setNotice] = useState<McpNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, ProbeCacheEntry>>({});
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [evalState, setEvalState] = useState<EvalState>(INITIAL_EVAL);

  const [editor, setEditor] = useState<ServerDraft | null>(null);
  const [editorErrors, setEditorErrors] = useState<ServerDraftErrors>({});

  const [reloadNonce, setReloadNonce] = useState(0);

  const refresh = useCallback((): void => {
    setBoot(INITIAL_BOOT);
    setProbes({});
    setReloadNonce((n) => n + 1);
  }, []);

  const reloadSilently = useCallback((): void => {
    setReloadNonce((n) => n + 1);
  }, []);

  const retryKernel = useCallback((): void => {
    setKernelState(kernel.status().state);
    setBoot(INITIAL_BOOT);
    setReloadNonce((n) => n + 1);
  }, [kernel]);

  useEffect(() => {
    return kernel.subscribeStatus((status) => {
      setKernelState(status.state);
    });
  }, [kernel]);

  // boot：一次拉齐 服务器 / 策略 / 授权 / 对话白名单 / 审计(500) / mcpManager 运行状态。
  useEffect(() => {
    if (!kernelUsable) return;
    let stale = false;
    void (async () => {
      try {
        const [serverList, policyList, grantList, liteLists, auditList, managerList] =
          await Promise.all([
            api.listServers(kernel),
            api.listPolicies(kernel),
            api.listGrants(kernel),
            api.listLiteTools(kernel),
            api.listAudit(kernel, logic.AUDIT_LIMIT),
            api.managerList(kernel),
          ]);
        if (stale) return;
        setServers(serverList);
        setPolicies(policyList);
        setGrants(grantList);
        setLite(liteLists);
        setAudit(auditList);
        setManager(managerList);
        setBoot({ state: "ready", error: null });
      } catch (err) {
        if (stale) return;
        const info = api.describeRpcError(err);
        if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
        setBoot({ state: "error", error: info });
      }
    })();
    return () => {
      stale = true;
    };
  }, [kernel, kernelUsable, reloadNonce]);

  const reportActionError = useCallback(
    (err: unknown): void => {
      const info = api.describeRpcError(err);
      if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
      setNotice({ kind: "error", text: logic.describeMcpError(t, info) });
    },
    [t]
  );

  const activeServer = useMemo<McpServerRecord | null>(() => {
    if (servers.length === 0) return null;
    const hit =
      selectedServerId === null ? undefined : servers.find((s) => s.id === selectedServerId);
    return hit ?? servers[0] ?? null;
  }, [servers, selectedServerId]);

  const activeServerId = activeServer === null ? null : activeServer.id;
  const activeProbe = activeServer === null ? undefined : probes[activeServer.serverName];
  const activeTools = useMemo(
    () => logic.probeToolNames(activeProbe?.outcome ?? null),
    [activeProbe]
  );
  const policyRowList = useMemo(
    () => (activeServer === null ? [] : logic.policyRows(activeServer.id, activeTools, policies)),
    [activeServer, activeTools, policies]
  );
  const liteRowList = useMemo(
    () => (activeServer === null ? [] : logic.liteRows(activeServer.id, activeTools, lite)),
    [activeServer, activeTools, lite]
  );

  // ── 工具探测（mcpPolicy/managerProbe 透传） ─────────────────────────────────
  const runProbe = useCallback(
    (serverName: string, announce: boolean): void => {
      setProbes((prev) => ({
        ...prev,
        [serverName]: { status: "probing", outcome: null, error: null },
      }));
      api
        .managerProbe(kernel, serverName)
        .then((result) => {
          if (!result.available) {
            setProbes((prev) => ({
              ...prev,
              [serverName]: { status: "unavailable", outcome: null, error: result.error },
            }));
            if (announce) {
              setNotice({ kind: "error", text: t("panel.mcp.servers.probeUnavailable") });
            }
            return;
          }
          if (result.outcome !== null && result.outcome.ok) {
            setProbes((prev) => ({
              ...prev,
              [serverName]: { status: "ok", outcome: result.outcome, error: null },
            }));
            if (announce) {
              setNotice({
                kind: "ok",
                text: t("panel.mcp.servers.probeUpdated", { n: result.outcome.toolNames.length }),
              });
            }
            return;
          }
          const message =
            result.outcome !== null
              ? result.outcome.message
              : (result.error ?? t("panel.mcp.servers.probeFailed", { message: "" }));
          setProbes((prev) => ({
            ...prev,
            [serverName]: { status: "failed", outcome: result.outcome, error: message },
          }));
          if (announce) {
            setNotice({
              kind: "error",
              text: t("panel.mcp.servers.probeFailed", { message }),
            });
          }
        })
        .catch((err: unknown) => {
          const info = api.describeRpcError(err);
          if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
          const message = info.message !== "" ? info.message : info.code;
          setProbes((prev) => ({
            ...prev,
            [serverName]: { status: "failed", outcome: null, error: message },
          }));
          if (announce) {
            setNotice({
              kind: "error",
              text: t("panel.mcp.servers.probeFailed", { message }),
            });
          }
        });
    },
    [kernel, t]
  );

  // 进入「工具与策略」页签且未探测过当前服务器 → 自动探测一次（微任务里发起，effect 体内不直接 setState）。
  useEffect(() => {
    if (!kernelUsable || tab !== "tools" || activeServer === null) return;
    const name = activeServer.serverName;
    if (probes[name] !== undefined) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) runProbe(name, false);
    });
    return () => {
      cancelled = true;
    };
  }, [kernelUsable, tab, activeServer, probes, runProbe]);

  const selectServer = useCallback((id: string): void => {
    setSelectedServerId(id);
  }, []);

  const setTab = useCallback((next: McpTab): void => {
    setTabState(next);
  }, []);

  // ── 服务器编辑 ─────────────────────────────────────────────────────────────
  const openNewServer = useCallback((): void => {
    setEditorErrors({});
    setPendingDelete(null);
    setNotice(null);
    setTabState("servers");
    setEditor(logic.emptyServerDraft());
  }, []);

  const openEditServer = useCallback((server: McpServerRecord): void => {
    setEditorErrors({});
    setPendingDelete(null);
    setNotice(null);
    setEditor(logic.draftFromServer(server));
  }, []);

  const closeEditor = useCallback((): void => {
    setEditor(null);
    setEditorErrors({});
  }, []);

  const patchServerDraft = useCallback((patch: Partial<ServerDraft>): void => {
    setEditor((prev) => (prev === null ? prev : { ...prev, ...patch }));
    setEditorErrors((prev) => {
      const next = { ...prev };
      if (patch.name !== undefined) delete next.name;
      if (patch.command !== undefined) delete next.command;
      if (patch.serverName !== undefined) delete next.serverName;
      if (patch.envRows !== undefined) delete next.env;
      return next;
    });
  }, []);

  const addEnvRow = useCallback((): void => {
    setEditor((prev) =>
      prev === null ? prev : { ...prev, envRows: [...prev.envRows, logic.newEnvRow()] }
    );
  }, []);

  const removeEnvRow = useCallback((uid: string): void => {
    setEditor((prev) =>
      prev === null ? prev : { ...prev, envRows: prev.envRows.filter((row) => row.uid !== uid) }
    );
    setEditorErrors((prev) => {
      const next = { ...prev };
      delete next.env;
      return next;
    });
  }, []);

  const patchEnvRow = useCallback((uid: string, patch: Partial<EnvRowDraft>): void => {
    setEditor((prev) =>
      prev === null
        ? prev
        : {
            ...prev,
            envRows: prev.envRows.map((row) => (row.uid === uid ? { ...row, ...patch } : row)),
          }
    );
    setEditorErrors((prev) => {
      const next = { ...prev };
      delete next.env;
      return next;
    });
  }, []);

  const saveServer = useCallback((): void => {
    if (editor === null || busy || readOnly) return;
    const errors = logic.validateServerDraft(editor);
    setEditorErrors(errors);
    if (
      errors.name !== undefined ||
      errors.command !== undefined ||
      errors.serverName !== undefined ||
      errors.env !== undefined
    ) {
      return;
    }
    const payload = logic.draftToServerPayload(editor);
    setBusy(true);
    api
      .putServer(kernel, payload)
      .then((record) => {
        setEditor(null);
        setEditorErrors({});
        setSelectedServerId(record.id);
        // 配置变更后旧探测缓存失效（下次进工具页/白名单页重新探测）。
        setProbes((prev) => {
          const next = { ...prev };
          delete next[record.serverName];
          return next;
        });
        setNotice({
          kind: "ok",
          text: t("panel.mcp.servers.form.saved", {
            name: record.name,
            serverName: record.serverName,
          }),
        });
        reloadSilently();
      })
      .catch((err: unknown) => {
        reportActionError(err);
      })
      .finally(() => {
        setBusy(false);
      });
  }, [editor, busy, readOnly, kernel, reloadSilently, reportActionError, t]);

  const toggleServerEnabled = useCallback(
    (server: McpServerRecord): void => {
      if (busy || readOnly) return;
      setBusy(true);
      const next = !server.enabled;
      api
        .setServerEnabled(kernel, server.id, next)
        .then((record) => {
          setServers((prev) => prev.map((item) => (item.id === record.id ? record : item)));
          setNotice({
            kind: "ok",
            text: next
              ? t("panel.mcp.servers.enabledDone", { name: record.name })
              : t("panel.mcp.servers.disabledDone", { name: record.name }),
          });
          reloadSilently();
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, reloadSilently, reportActionError, t]
  );

  const askDeleteServer = useCallback((id: string): void => {
    setPendingDelete(id);
  }, []);

  const cancelDeleteServer = useCallback((): void => {
    setPendingDelete(null);
  }, []);

  const confirmDeleteServer = useCallback(
    (server: McpServerRecord): void => {
      if (busy || readOnly) return;
      setBusy(true);
      setPendingDelete(null);
      api
        .deleteServer(kernel, server.id)
        .then((deleted) => {
          if (!deleted) {
            setNotice({
              kind: "error",
              text: logic.describeMcpError(t, { code: "mcp/not-found", message: "" }),
            });
            return;
          }
          setServers((prev) => prev.filter((item) => item.id !== server.id));
          setPolicies((prev) => prev.filter((item) => item.serverId !== server.id));
          setGrants((prev) => prev.filter((item) => item.serverId !== server.id));
          setLite((prev) => ({
            allows: prev.allows.filter((item) => item.serverId !== server.id),
            excludes: prev.excludes.filter((item) => item.serverId !== server.id),
          }));
          if (selectedServerId === server.id) setSelectedServerId(null);
          setProbes((prev) => {
            const next = { ...prev };
            delete next[server.serverName];
            return next;
          });
          setNotice({ kind: "ok", text: t("panel.mcp.servers.deleted", { name: server.name }) });
          reloadSilently();
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, selectedServerId, reloadSilently, reportActionError, t]
  );

  const reconnectServer = useCallback(
    (server: McpServerRecord): void => {
      if (busy || readOnly) return;
      setReconnecting(server.serverName);
      api
        .managerRestart(kernel, server.serverName)
        .then((result) => {
          if (!result.available) {
            setNotice({ kind: "error", text: t("panel.mcp.servers.reconnectUnavailable") });
            return;
          }
          if (result.ok) {
            setNotice({
              kind: "ok",
              text: t("panel.mcp.servers.reconnected", { name: server.name }),
            });
          } else {
            setNotice({
              kind: "error",
              text: t("panel.mcp.servers.reconnectFailed", {
                message: result.error ?? "",
              }),
            });
          }
          reloadSilently();
        })
        .catch((err: unknown) => {
          const info = api.describeRpcError(err);
          if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
          setNotice({
            kind: "error",
            text: t("panel.mcp.servers.reconnectFailed", {
              message: info.message !== "" ? info.message : info.code,
            }),
          });
        })
        .finally(() => {
          setReconnecting(null);
        });
    },
    [busy, readOnly, kernel, reloadSilently, t]
  );

  const probeServer = useCallback(
    (server: McpServerRecord): void => {
      runProbe(server.serverName, true);
    },
    [runProbe]
  );

  // ── 策略矩阵 ───────────────────────────────────────────────────────────────
  const applyPolicy = useCallback(
    (
      serverId: string,
      serverName: string,
      tool: string,
      action: "allow" | "ask" | "deny" | "clear"
    ): void => {
      if (busy || readOnly) return;
      setBusy(true);
      api
        .setPolicy(kernel, serverId, tool, action)
        .then((record) => {
          setPolicies((prev) => {
            const rest = prev.filter((p) => !(p.serverId === serverId && p.tool === tool));
            if (action === "clear" || record === null) return rest;
            return [...rest, record];
          });
          const wildcard = tool === "*";
          if (action === "clear") {
            setNotice({
              kind: "ok",
              text: wildcard
                ? t("panel.mcp.tools.wildcardCleared", { server: serverName })
                : t("panel.mcp.tools.policyCleared", { server: serverName, tool }),
            });
          } else {
            setNotice({
              kind: "ok",
              text: wildcard
                ? t("panel.mcp.tools.wildcardSaved", { server: serverName, action })
                : t("panel.mcp.tools.policySaved", { server: serverName, tool, action }),
            });
          }
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, reportActionError, t]
  );

  // ── 授权 ───────────────────────────────────────────────────────────────────
  const addGrant = useCallback(
    (
      serverId: string,
      serverName: string,
      tool: string,
      minutesText: string,
      mode: "grant" | "once"
    ): void => {
      if (busy || readOnly) return;
      if (serverId === "") {
        setNotice({ kind: "error", text: t("panel.mcp.grants.form.needServer") });
        return;
      }
      if (mode === "once") {
        setBusy(true);
        api
          .grantOnce(kernel, serverId, tool)
          .then((record) => {
            if (record !== null) {
              setGrants((prev) => [
                ...prev.filter((g) => !(g.serverId === serverId && g.tool === tool)),
                record,
              ]);
            }
            setNotice({
              kind: "ok",
              text: t("panel.mcp.grants.form.grantedOnce", { server: serverName, tool }),
            });
          })
          .catch((err: unknown) => {
            reportActionError(err);
          })
          .finally(() => {
            setBusy(false);
          });
        return;
      }
      const trimmed = minutesText.trim();
      const minutes = trimmed === "" ? Number.NaN : Number(trimmed);
      if (!logic.isValidGrantMinutes(minutes)) {
        setNotice({ kind: "error", text: t("panel.mcp.grants.form.errMinutes") });
        return;
      }
      setBusy(true);
      api
        .grantTool(kernel, serverId, tool, minutes)
        .then((record) => {
          if (record !== null) {
            setGrants((prev) => [
              ...prev.filter((g) => !(g.serverId === serverId && g.tool === tool)),
              record,
            ]);
          }
          const duration =
            minutes === 0
              ? t("panel.mcp.grants.form.durationPermanent")
              : t("panel.mcp.grants.form.durationMinutes", { minutes });
          setNotice({
            kind: "ok",
            text: t("panel.mcp.grants.form.granted", { server: serverName, tool, duration }),
          });
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, reportActionError, t]
  );

  const revokeGrant = useCallback(
    (serverId: string, serverName: string, tool: string): void => {
      if (busy || readOnly) return;
      setBusy(true);
      api
        .revokeTool(kernel, serverId, tool)
        .then((revoked) => {
          if (!revoked) {
            setNotice({
              kind: "error",
              text: logic.describeMcpError(t, { code: "mcp/not-found", message: "" }),
            });
            return;
          }
          setGrants((prev) => prev.filter((g) => !(g.serverId === serverId && g.tool === tool)));
          setNotice({
            kind: "ok",
            text: t("panel.mcp.grants.revoked", { server: serverName, tool }),
          });
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, reportActionError, t]
  );

  // ── 对话（lite）白名单 ─────────────────────────────────────────────────────
  const setLiteTool = useCallback(
    (serverId: string, tool: string, allowed: boolean): void => {
      if (busy || readOnly) return;
      setBusy(true);
      api
        .setLiteTool(kernel, serverId, tool, allowed)
        .then((lists) => {
          setLite(lists);
          setNotice({ kind: "ok", text: t("panel.mcp.lite.updated") });
        })
        .catch((err: unknown) => {
          reportActionError(err);
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [busy, readOnly, kernel, reportActionError, t]
  );

  // ── 决策预览 ───────────────────────────────────────────────────────────────
  const runEvaluate = useCallback(
    (toolName: string): void => {
      const name = toolName.trim();
      if (name === "") {
        setEvalState({
          status: "error",
          toolName: name,
          text: t("panel.mcp.tools.evalEmpty"),
          result: null,
        });
        return;
      }
      setEvalState({ status: "busy", toolName: name, text: "", result: null });
      api
        .evaluateTool(kernel, name)
        .then((result) => {
          setEvalState({
            status: "done",
            toolName: name,
            text: logic.describeEvaluate(t, result),
            result,
          });
        })
        .catch((err: unknown) => {
          const info = api.describeRpcError(err);
          if (logic.isSchemaTooNew(info.code)) setReadOnly(true);
          setEvalState({
            status: "error",
            toolName: name,
            text: t("panel.mcp.tools.evalFailed", { message: logic.describeMcpError(t, info) }),
            result: null,
          });
        });
    },
    [kernel, t]
  );

  // ── 审计刷新 ───────────────────────────────────────────────────────────────
  const refreshAudit = useCallback((): void => {
    api
      .listAudit(kernel, logic.AUDIT_LIMIT)
      .then((rows) => {
        setAudit(rows);
      })
      .catch((err: unknown) => {
        reportActionError(err);
      });
  }, [kernel, reportActionError]);

  return {
    t,
    kernelState,
    kernelUsable,
    tab,
    setTab,
    boot,
    servers,
    policies,
    grants,
    lite,
    audit,
    manager,
    readOnly,
    notice,
    busy,
    pendingDelete,
    reconnecting,
    probes,
    activeServerId,
    activeServer,
    activeTools,
    policyRowList,
    liteRowList,
    evalState,
    editor,
    editorErrors,
    retryKernel,
    refresh,
    selectServer,
    openNewServer,
    openEditServer,
    closeEditor,
    patchServerDraft,
    addEnvRow,
    removeEnvRow,
    patchEnvRow,
    saveServer,
    toggleServerEnabled,
    askDeleteServer,
    cancelDeleteServer,
    confirmDeleteServer,
    reconnectServer,
    probeServer,
    applyPolicy,
    addGrant,
    revokeGrant,
    setLite: setLiteTool,
    runEvaluate,
    refreshAudit,
  };
}
