import { useState, useEffect, useMemo } from "react";
import clsx from "clsx";
import {
  Plus,
  Trash2,
  Wrench,
  Play,
  Puzzle,
  FileDown,
  Pencil,
  Plug,
  Undo2,
  Save,
} from "lucide-react";
import { useT } from "@/lib/i18n";
import { askPrompt, askConfirm } from "@/components/ui/ConfirmDialog";
import {
  mcpListServers,
  mcpSaveServer,
  mcpDeleteServer,
  mcpListTools,
  mcpCallTool,
  mcpListLiteTools,
  mcpSetLiteTool,
  mcpListPermissions,
  mcpListGrants,
  mcpAudit,
  type McpPermissionDto,
  type McpGrantDto,
  type McpAuditDto,
} from "@/lib/tauri";
import { showToast } from "@/components/ui/Toast";
import type { McpServerDto as McpServer, McpToolDto as McpTool } from "@/types";
import { McpSecurityPanel } from "./mcp-manager/SecurityPanel";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { SearchInput } from "@/components/ui/SearchInput";
import { Checkbox } from "@/components/ui/Checkbox";
import { Switch } from "@/components/ui/Switch";
import { Badge, StatusDot } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingState } from "@/components/ui/LoadingState";
import { ErrorState } from "@/components/ui/ErrorState";

/** 服务端资源面板：左侧服务器列表 + 右侧工具/调用详情。 */
export function McpManager() {
  const t = useT();
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [envText, setEnvText] = useState("");
  // 编辑服务器：env 不回填任何已存值（T-100：敏感值不能进 DOM）
  const [editingServer, setEditingServer] = useState<McpServer | null>(null);
  const [editName, setEditName] = useState("");
  const [editCommand, setEditCommand] = useState("");
  const [editArgs, setEditArgs] = useState("");
  const [editEnvText, setEditEnvText] = useState("");
  const [tools, setTools] = useState<Record<string, McpTool[]>>({});
  const [testing, setTesting] = useState<Record<string, string>>({});
  const [toolOutput, setToolOutput] = useState<Record<string, string>>({});
  const [toolArgs, setToolArgs] = useState<Record<string, string>>({});
  // MCP Apps 富 UI:ui:// 资源 HTML(沙箱 iframe 渲染)
  const [toolUi, setToolUi] = useState<Record<string, string | null>>({});
  // 权限 + 临时授权 + 审计(18/19)
  const [permissions, setPermissions] = useState<McpPermissionDto[]>([]);
  const [grants, setGrants] = useState<McpGrantDto[]>([]);
  const [audit, setAudit] = useState<McpAuditDto[]>([]);
  // 临时授权表单(服务器/工具/分钟)
  const [grantServer, setGrantServer] = useState("");
  const [grantTool, setGrantTool] = useState("");
  const [grantMinutes, setGrantMinutes] = useState(30);
  // 「对话可用」白名单：key = `${serverId}\u001f${tool}`，tool="*" 表示整服务器
  const [liteTools, setLiteTools] = useState<Set<string>>(() => new Set());

  const refreshSecurity = async () => {
    try {
      setPermissions(await mcpListPermissions());
      setGrants(await mcpListGrants());
      setAudit(await mcpAudit(30));
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    void refreshSecurity();
  }, []);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      setServers(await mcpListServers());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void refresh();
  }, []);

  // 对话可用白名单：打开设置时读一次，勾选即保存
  const refreshLiteTools = async () => {
    try {
      const list = await mcpListLiteTools();
      setLiteTools(new Set(list.map(([sid, tool]) => liteToolKey(sid, tool))));
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    void refreshLiteTools();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        (s.args ?? []).some((a) => a.toLowerCase().includes(q))
    );
  }, [servers, search]);

  const selected = servers.find((s) => s.id === selectedId) ?? null;

  const toggleLiteTool = async (serverId: string, tool: string, allowed: boolean) => {
    try {
      await mcpSetLiteTool(serverId, tool, allowed);
      setLiteTools((prev) => {
        const next = new Set(prev);
        const key = liteToolKey(serverId, tool);
        if (allowed) next.add(key);
        else next.delete(key);
        return next;
      });
    } catch (e) {
      showToast("error", t("mcp.liteSaveFail", { e: String(e) }));
    }
  };

  /** 启用/禁用：复用 mcp_save_server 的 partial 更新，后端字段已存在。 */
  const toggleEnabled = async (s: McpServer) => {
    try {
      await mcpSaveServer({ ...s, enabled: !s.enabled });
      setServers((prev) => prev.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)));
    } catch (e) {
      showToast("error", String(e));
    }
  };

  const parseEnv = (text: string): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const line of text.split("\n")) {
      const idx = line.indexOf("=");
      if (idx > 0) env[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return env;
  };

  const addServer = async () => {
    if (!name.trim() || !command.trim()) {
      showToast("error", t("mcp.nameRequired"));
      return;
    }
    const s: McpServer = {
      id: crypto.randomUUID(),
      name: name.trim(),
      command: command.trim(),
      args: args.split(/\s+/).filter(Boolean),
      env: parseEnv(envText),
      enabled: true,
      created_at: new Date().toISOString(),
    };
    try {
      await mcpSaveServer(s);
      setName("");
      setCommand("");
      setArgs("");
      setEnvText("");
      setShowAdd(false);
      await refresh();
      setSelectedId(s.id);
      showToast("success", t("mcp.added"));
    } catch (e) {
      showToast("error", String(e));
    }
  };

  const removeServer = async (s: McpServer) => {
    if (!(await askConfirm(`确定删除 MCP 服务器「${s.name}」？`))) return;
    try {
      await mcpDeleteServer(s.id);
      if (selectedId === s.id) setSelectedId(null);
      setServers((prev) => prev.filter((x) => x.id !== s.id));
      showToast("success", `已删除 MCP 服务器「${s.name}」`);
    } catch (e) {
      showToast("error", String(e));
    }
  };

  const startEdit = (s: McpServer) => {
    setEditingServer(s);
    setSelectedId(s.id);
    setEditName(s.name);
    setEditCommand(s.command);
    setEditArgs((s.args ?? []).join(" "));
    // 敏感值不回填：留空表示保留原 env
    setEditEnvText("");
  };

  const saveEdit = async () => {
    if (!editingServer) return;
    if (!editName.trim() || !editCommand.trim()) {
      showToast("error", t("mcp.nameRequired"));
      return;
    }
    const env = editEnvText.trim() ? parseEnv(editEnvText) : (editingServer.env ?? {});
    const next: McpServer = {
      ...editingServer,
      name: editName.trim(),
      command: editCommand.trim(),
      args: editArgs.split(/\s+/).filter(Boolean),
      env,
    };
    try {
      await mcpSaveServer(next);
      setServers((prev) => prev.map((x) => (x.id === next.id ? next : x)));
      setEditingServer(null);
      showToast("success", "MCP 服务器已保存");
    } catch (e) {
      showToast("error", String(e));
    }
  };

  // 导入标准 MCP 配置：{"mcpServers":{"name":{"command","args","env"}}}
  const importConfig = async () => {
    const raw = await askPrompt(t("mcp.importPrompt"), '{"mcpServers":{}}');
    if (raw === null) return;
    let parsed: {
      mcpServers?: Record<
        string,
        { command?: string; args?: unknown[]; env?: Record<string, string>; enabled?: boolean }
      >;
    };
    try {
      parsed = JSON.parse(raw);
    } catch {
      showToast("error", t("mcp.jsonFail"));
      return;
    }
    const imported = parsed?.mcpServers;
    if (!imported || typeof imported !== "object") {
      showToast("error", t("mcp.missingMcpServers"));
      return;
    }
    const entries = Object.entries(imported);
    if (entries.length === 0) {
      showToast("info", t("mcp.noneToImport"));
      return;
    }
    let ok = 0;
    for (const [serverName, conf] of entries) {
      if (!conf || !conf.command) {
        showToast("error", t("mcp.skipped", { name: serverName }));
        continue;
      }
      const s: McpServer = {
        id: crypto.randomUUID(),
        name: serverName,
        command: conf.command,
        args: Array.isArray(conf.args) ? conf.args.map(String) : [],
        env: conf.env && typeof conf.env === "object" ? conf.env : {},
        enabled: conf.enabled !== false,
        created_at: new Date().toISOString(),
      };
      try {
        await mcpSaveServer(s);
        ok++;
      } catch (e) {
        showToast("error", t("mcp.importFail", { name: serverName, e: String(e) }));
      }
    }
    await refresh();
    if (ok > 0) showToast("success", t("mcp.imported", { n: ok }));
  };

  const loadTools = async (s: McpServer) => {
    if (!s.enabled) {
      showToast("info", t("mcp.notEnabled", { name: s.name }));
      return;
    }
    setSelectedId(s.id);
    setTesting((p) => ({ ...p, [s.id]: "loading" }));
    try {
      const list = await mcpListTools(s.id);
      setTools((p) => ({ ...p, [s.id]: list }));
      setTesting((p) => ({ ...p, [s.id]: "" }));
    } catch (e) {
      setTesting((p) => ({ ...p, [s.id]: "" }));
      showToast("error", `${s.name}: ${e}`);
    }
  };

  const runTool = async (s: McpServer, tool: McpTool) => {
    let argsObj: Record<string, unknown> = {};
    try {
      const raw = toolArgs[tool.name];
      argsObj = raw ? JSON.parse(raw) : {};
    } catch {
      showToast("error", t("mcp.invalidJson"));
      return;
    }
    setTesting((p) => ({ ...p, [`${s.id}:${tool.name}`]: "running" }));
    try {
      const r = await mcpCallTool(s.id, tool.name, argsObj);
      setToolOutput((p) => ({
        ...p,
        [`${s.id}:${tool.name}`]: r.content || t("mcp.emptyResult"),
      }));
      // MCP Apps 富 UI:工具返回 ui:// 资源时,沙箱 iframe 渲染(而非纯文本)
      setToolUi((p) => ({ ...p, [`${s.id}:${tool.name}`]: r.ui_html || null }));
    } catch (e) {
      setToolOutput((p) => ({ ...p, [`${s.id}:${tool.name}`]: t("mcp.error", { e: String(e) }) }));
      setToolUi((p) => ({ ...p, [`${s.id}:${tool.name}`]: null }));
    }
    setTesting((p) => ({ ...p, [`${s.id}:${tool.name}`]: "" }));
  };

  const serverTools = selected ? (tools[selected.id] ?? null) : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-sp-3">
      <div className="flex shrink-0 flex-wrap items-center gap-sp-2">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索服务器名称或命令"
          className="w-64 max-w-full"
        />
        <div className="flex-1" />
        <Button
          variant="ghost"
          icon={<FileDown className="h-3.5 w-3.5" />}
          onClick={() => void importConfig()}
          title={t("mcp.importTitle")}
        >
          {t("mcp.import")}
        </Button>
        <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setShowAdd((v) => !v)}>
          {t("mcp.add")}
        </Button>
      </div>

      {showAdd && (
        <div className="shrink-0 space-y-sp-2 rounded-[var(--radius-md)] border border-line bg-surface-2/40 p-sp-3">
          <div className="flex flex-wrap gap-sp-2">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("mcp.namePlaceholder")}
              className="min-w-[180px] flex-1"
            />
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={t("mcp.commandPlaceholder")}
              className="min-w-[180px] flex-1"
            />
          </div>
          <Input
            value={args}
            onChange={(e) => setArgs(e.target.value)}
            placeholder={t("mcp.argsPlaceholder")}
          />
          <Textarea
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
            rows={2}
            placeholder={t("mcp.envPlaceholder")}
          />
          <div className="flex justify-end gap-sp-2">
            <Button variant="ghost" onClick={() => setShowAdd(false)}>
              {t("settings.cancel")}
            </Button>
            <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={() => void addServer()}>
              {t("mcp.add")}
            </Button>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-sp-3 md:flex-row">
        <aside className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface md:w-80">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <LoadingState message="正在加载 MCP 服务器…" />
            ) : error ? (
              <ErrorState message={error} onRetry={() => void refresh()} />
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<Plug className="h-6 w-6" />}
                title={servers.length === 0 ? t("mcp.empty") : "没有匹配的服务器"}
                description={servers.length === 0 ? "点击右上角「添加服务器」" : "换个关键词试试"}
              />
            ) : (
              filtered.map((s) => (
                <div
                  key={s.id}
                  className={clsx(
                    "border-b border-line px-sp-2 py-sp-2 transition-colors",
                    selectedId === s.id && "bg-blue-50/60"
                  )}
                >
                  <div className="flex items-center gap-sp-2">
                    <StatusDot
                      tone={s.enabled ? "success" : "neutral"}
                      label={s.enabled ? t("mcp.enabled") : t("mcp.disabled")}
                    />
                    <button
                      type="button"
                      onClick={() => setSelectedId(s.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="block truncate text-fs-13 font-medium text-ink">
                        {s.name}
                      </span>
                      <span className="block truncate text-fs-11 text-ink-mute">{s.command}</span>
                    </button>
                    {Object.keys(s.env ?? {}).length > 0 && (
                      <span
                        className="shrink-0 text-fs-11 text-ink-mute"
                        // T-100:env 值可能是 token/密码,绝不能进 DOM(悬停/检查元素即可读)。
                        // 只显示 key 名,值一律不渲染。
                        title={Object.keys(s.env ?? {}).join(", ")}
                      >
                        ⚙ {Object.keys(s.env ?? {}).length} env
                      </span>
                    )}
                    <Switch
                      size="sm"
                      checked={s.enabled}
                      onChange={() => void toggleEnabled(s)}
                      ariaLabel={s.enabled ? t("mcp.enabled") : t("mcp.disabled")}
                    />
                  </div>
                  <div className="mt-sp-1 flex items-center gap-sp-1">
                    <IconButton
                      size="sm"
                      icon={<Wrench className="h-3.5 w-3.5" />}
                      label={t("mcp.loadTools")}
                      onClick={() => void loadTools(s)}
                      disabled={testing[s.id] === "loading"}
                    />
                    <IconButton
                      size="sm"
                      icon={<Pencil className="h-3.5 w-3.5" />}
                      label="编辑服务器"
                      onClick={() => startEdit(s)}
                    />
                    <IconButton
                      size="sm"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      label={t("mcp.delete")}
                      className="hover:text-danger"
                      onClick={() => void removeServer(s)}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>

        <section className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-[var(--radius-lg)] border border-line bg-surface p-sp-3">
          {editingServer ? (
            <div className="space-y-sp-2">
              <div className="flex items-center justify-between">
                <h3 className="text-fs-15 font-semibold text-ink">编辑服务器</h3>
                <IconButton
                  size="sm"
                  icon={<Undo2 className="h-3.5 w-3.5" />}
                  label="关闭编辑器"
                  onClick={() => setEditingServer(null)}
                />
              </div>
              <div className="flex flex-wrap gap-sp-2">
                <Input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder={t("mcp.namePlaceholder")}
                  className="min-w-[180px] flex-1"
                />
                <Input
                  value={editCommand}
                  onChange={(e) => setEditCommand(e.target.value)}
                  placeholder={t("mcp.commandPlaceholder")}
                  className="min-w-[180px] flex-1"
                />
              </div>
              <Input
                value={editArgs}
                onChange={(e) => setEditArgs(e.target.value)}
                placeholder={t("mcp.argsPlaceholder")}
              />
              <Textarea
                value={editEnvText}
                onChange={(e) => setEditEnvText(e.target.value)}
                rows={2}
                placeholder="每行 KEY=VALUE；留空则保留现有环境变量（敏感值不会回显）"
              />
              <div className="flex justify-end gap-sp-2">
                <Button variant="ghost" onClick={() => setEditingServer(null)}>
                  {t("settings.cancel")}
                </Button>
                <Button icon={<Save className="h-3.5 w-3.5" />} onClick={() => void saveEdit()}>
                  {t("settings.save")}
                </Button>
              </div>
            </div>
          ) : selected ? (
            <div className="space-y-sp-2">
              <div className="flex flex-wrap items-center gap-sp-2">
                <Puzzle className="h-4 w-4 text-blue-500" />
                <h3 className="truncate text-fs-15 font-semibold text-ink">{selected.name}</h3>
                <Badge tone={selected.enabled ? "success" : "neutral"}>
                  {selected.enabled ? t("mcp.enabled") : t("mcp.disabled")}
                </Badge>
                <div className="flex-1" />
                <Checkbox
                  checked={liteTools.has(liteToolKey(selected.id, "*"))}
                  onChange={(checked) => void toggleLiteTool(selected.id, "*", checked)}
                  label={<span className="text-fs-11">{t("mcp.liteServer")}</span>}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Wrench className="h-3.5 w-3.5" />}
                  onClick={() => void loadTools(selected)}
                  disabled={testing[selected.id] === "loading"}
                >
                  {t("mcp.loadTools")}
                </Button>
              </div>

              {serverTools === null ? (
                <EmptyState
                  icon={<Wrench className="h-6 w-6" />}
                  title="尚未加载工具"
                  description="点击上方「加载工具」查看该服务器提供的工具"
                />
              ) : serverTools.length === 0 ? (
                <EmptyState
                  icon={<Wrench className="h-6 w-6" />}
                  title={t("mcp.noTools")}
                  description="服务器已连接但没有返回工具列表"
                />
              ) : (
                <div className="space-y-sp-1">
                  {serverTools.map((tool) => (
                    <div key={tool.name} className="rounded-[var(--radius-md)] border border-line">
                      <div className="flex flex-wrap items-center gap-sp-2 px-sp-3 py-sp-2">
                        <span className="text-fs-12 font-medium text-ink">{tool.name}</span>
                        {tool.description && (
                          <span className="min-w-0 flex-1 truncate text-fs-11 text-ink-mute">
                            {tool.description}
                          </span>
                        )}
                        <Checkbox
                          checked={liteTools.has(liteToolKey(selected.id, tool.name))}
                          onChange={(checked) =>
                            void toggleLiteTool(selected.id, tool.name, checked)
                          }
                          label={<span className="text-fs-11">{t("mcp.liteTool")}</span>}
                        />
                        <Button
                          size="sm"
                          icon={<Play className="h-3 w-3" />}
                          onClick={() => void runTool(selected, tool)}
                          disabled={testing[`${selected.id}:${tool.name}`] === "running"}
                        >
                          {testing[`${selected.id}:${tool.name}`] === "running"
                            ? t("mcp.calling")
                            : t("mcp.call")}
                        </Button>
                      </div>
                      <div className="px-sp-3 pb-sp-2">
                        <Input
                          value={toolArgs[tool.name] ?? ""}
                          onChange={(e) =>
                            setToolArgs((p) => ({ ...p, [tool.name]: e.target.value }))
                          }
                          placeholder={t("mcp.argsJsonPlaceholder", {
                            example: JSON.stringify(exampleArgs(tool.input_schema)),
                          })}
                          className="font-mono text-fs-11"
                        />
                      </div>
                      {toolUi[`${selected.id}:${tool.name}`] ? (
                        <div className="border-t border-line">
                          {/*
                            ui_html 来自 MCP 服务器，是不可信内容。
                            不能同时开 allow-scripts + allow-same-origin：srcdoc 文档会
                            继承宿主源，sandbox 等同于不存在；而 dev CSP 含 unsafe-inline，
                            内联脚本可直接调 window.__TAURI__ 的 IPC（T-008）。
                            只保留 allow-scripts：富 UI 的交互脚本照常运行，但文档获得
                            不透明源（opaque origin），同源 fetch/XHR/cookie/localStorage
                            与 Tauri IPC 均不可达。代价是依赖同源请求的 UI 无法直接取数；
                            若将来确需与宿主通信，应走 postMessage 白名单，而不是恢复
                            allow-same-origin。
                          */}
                          <iframe
                            sandbox="allow-scripts"
                            srcDoc={toolUi[`${selected.id}:${tool.name}`] ?? undefined}
                            className="h-64 w-full bg-surface"
                            title={`${tool.name} ui`}
                          />
                        </div>
                      ) : (
                        toolOutput[`${selected.id}:${tool.name}`] && (
                          <pre className="max-h-40 overflow-y-auto border-t border-line bg-surface-2 p-sp-2 text-fs-11 whitespace-pre-wrap text-ink">
                            {toolOutput[`${selected.id}:${tool.name}`]}
                          </pre>
                        )
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <EmptyState
              icon={<Plug className="h-6 w-6" />}
              title="选择左侧服务器查看工具"
              description="也可以直接点行内的「加载工具」"
            />
          )}

          {/* 权限 + 临时授权 + 审计日志(18/19):allow/ask/deny 策略 + 带过期授权 + 调用回放 */}
          <div className="mt-sp-3 border-t border-line pt-sp-3">
            <McpSecurityPanel
              servers={servers}
              tools={tools}
              permissions={permissions}
              grants={grants}
              audit={audit}
              grantServer={grantServer}
              setGrantServer={setGrantServer}
              grantTool={grantTool}
              setGrantTool={setGrantTool}
              grantMinutes={grantMinutes}
              setGrantMinutes={setGrantMinutes}
              refreshSecurity={refreshSecurity}
            />
          </div>
        </section>
      </div>
    </div>
  );
}

/** 白名单本地键：US(0x1F) 分隔，与 Rust 侧 `lite_tool_key` 同构。 */
function liteToolKey(serverId: string, tool: string): string {
  return `${serverId}\u001f${tool}`;
}

function exampleArgs(schema: unknown): Record<string, unknown> {
  const props = (
    schema as { properties?: Record<string, { type?: string; default?: unknown }> } | null
  )?.properties;
  if (!props) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    out[k] = v.type === "number" ? 0 : v.type === "boolean" ? true : v.default || "";
  }
  return out;
}
