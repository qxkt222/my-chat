// 子智能体编辑器：名字、能力描述、人设、模型、MCP 白名单、运行预算。
//
// 这里编辑的是「定义」，不是运行状态——保存后下一次派活才生效。

import { useEffect, useState } from "react";
import type { McpServerDto, McpToolDto, WorkerSpec } from "@/types";
import { mcpListServers, mcpListTools } from "@/lib/tauri";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useSkillStore } from "@/stores/useSkillStore";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { askConfirm } from "@/components/ui/ConfirmDialog";

interface Props {
  worker: WorkerSpec;
  /** 可联系的兄弟子体（不含自己）。 */
  peers: WorkerSpec[];
  /** 新建时标题用「添加子智能体」，编辑时用「编辑子智能体」。 */
  isNew: boolean;
  onSave: (w: WorkerSpec) => void;
  onDelete: () => void;
  onClose: () => void;
}

export function WorkerEditor({ worker, peers, isNew, onSave, onDelete, onClose }: Props) {
  const t = useT();
  const models = useSettingsStore((s) => s.models);
  const skills = useSkillStore((s) => s.skills);
  const [draft, setDraft] = useState<WorkerSpec>(worker);
  const [servers, setServers] = useState<McpServerDto[]>([]);
  const [toolsByServer, setToolsByServer] = useState<Record<string, McpToolDto[]>>({});
  const [toolQuery, setToolQuery] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    // 被禁用的服务器也列出来：配置仍然有效，只是当前不可用。
    mcpListServers()
      .then(setServers)
      .catch((e: unknown) => setLoadError(String(e)));
  }, []);

  const patch = (p: Partial<WorkerSpec>) => setDraft((d) => ({ ...d, ...p }));

  const toggleTool = (key: string, on: boolean) => {
    patch({
      mcp_tools: on
        ? [...new Set([...draft.mcp_tools, key])]
        : draft.mcp_tools.filter((k) => k !== key),
    });
  };

  const toggleSkill = (id: string, on: boolean) => {
    patch({
      skills: on ? [...new Set([...draft.skills, id])] : draft.skills.filter((k) => k !== id),
    });
  };

  const togglePeer = (id: string, on: boolean) => {
    patch({
      can_talk_to: on
        ? [...new Set([...draft.can_talk_to, id])]
        : draft.can_talk_to.filter((k) => k !== id),
    });
  };

  const loadTools = async (serverId: string) => {
    if (toolsByServer[serverId]) return;
    try {
      const tools = await mcpListTools(serverId);
      setToolsByServer((m) => ({ ...m, [serverId]: tools }));
    } catch (e) {
      setLoadError(String(e));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-lg border border-border bg-background shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold">
            {t(isNew ? "team.addWorker" : "team.editWorker")}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
          {loadError && (
            <div className="rounded border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              {loadError}
            </div>
          )}

          <Field label={t("team.field.name")}>
            <input
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
              className="w-full rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
          </Field>

          <Field label={t("team.field.description")}>
            <input
              value={draft.description}
              onChange={(e) => patch({ description: e.target.value })}
              className="w-full rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
          </Field>

          <Field label={t("team.field.prompt")}>
            <textarea
              value={draft.system_prompt}
              onChange={(e) => patch({ system_prompt: e.target.value })}
              rows={3}
              className="w-full resize-y rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
          </Field>

          <Field label={t("team.field.model")}>
            <select
              value={draft.model}
              onChange={(e) => patch({ model: e.target.value })}
              className="w-full rounded border border-input bg-background px-2 py-1.5 text-sm"
            >
              <option value="">—</option>
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name}（{m.model}）
                </option>
              ))}
            </select>
          </Field>

          <Field label={t("team.field.skills")}>
            <div className="space-y-1 rounded border border-input p-2">
              {skills.length === 0 && (
                <div className="text-xs text-muted-foreground">{t("team.field.skillsEmpty")}</div>
              )}
              {skills.map((sk) => {
                const checked = draft.skills.includes(sk.id);
                return (
                  <label key={sk.id} className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => toggleSkill(sk.id, e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">{sk.name}</span>
                      {sk.description && (
                        <span className="ml-1 text-muted-foreground">{sk.description}</span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </Field>

          <Field label={t("team.field.tools")}>
            <div className="space-y-2 rounded border border-input p-2">
              <input
                value={toolQuery}
                onChange={(e) => setToolQuery(e.target.value)}
                placeholder={t("team.field.toolSearch")}
                className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
              />
              {servers.length === 0 && (
                <div className="text-xs text-muted-foreground">{t("team.field.toolsHint")}</div>
              )}
              {servers.map((srv) => {
                const q = toolQuery.trim().toLowerCase();
                const loaded = toolsByServer[srv.id] !== undefined;
                const tools = (toolsByServer[srv.id] ?? []).filter(
                  (tool) => !q || tool.name.toLowerCase().includes(q)
                );
                // 搜索时跳过没有命中的服务器；还没加载的保持可见，展开后才有工具。
                if (q && loaded && tools.length === 0) return null;
                return (
                  <details
                    key={srv.id}
                    className="rounded border border-border/60"
                    onToggle={(e) => {
                      if ((e.target as HTMLDetailsElement).open) void loadTools(srv.id);
                    }}
                  >
                    <summary className="cursor-pointer px-2 py-1 text-xs font-medium">
                      {srv.name}
                      {!srv.enabled && (
                        <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                          {t("team.serverDisabled")}
                        </span>
                      )}
                    </summary>
                    <div className="space-y-1 px-2 pb-2">
                      {tools.map((tool) => {
                        const key = `${srv.id}/${tool.name}`;
                        const checked = draft.mcp_tools.includes(key);
                        return (
                          <label key={key} className="flex items-start gap-2 text-xs">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => toggleTool(key, e.target.checked)}
                              className="mt-0.5"
                            />
                            <span>
                              <span className="font-mono">{tool.name}</span>
                              {tool.description && (
                                <span className="ml-1 text-muted-foreground">
                                  {tool.description}
                                </span>
                              )}
                            </span>
                          </label>
                        );
                      })}
                      {!loaded && <div className="text-xs text-muted-foreground">…</div>}
                      {loaded && tools.length === 0 && q && (
                        <div className="text-xs text-muted-foreground">
                          {t("team.field.noToolMatch")}
                        </div>
                      )}
                    </div>
                  </details>
                );
              })}
            </div>
          </Field>

          <Field label={t("team.field.peers")}>
            <div className="space-y-1 rounded border border-input p-2">
              {peers.length === 0 && (
                <div className="text-xs text-muted-foreground">{t("team.field.peersEmpty")}</div>
              )}
              {peers.map((peer) => {
                const checked = draft.can_talk_to.includes(peer.id);
                return (
                  <label key={peer.id} className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => togglePeer(peer.id, e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">{peer.name || "—"}</span>
                      {peer.description && (
                        <span className="ml-1 text-muted-foreground">{peer.description}</span>
                      )}
                    </span>
                  </label>
                );
              })}
              <div className="text-[11px] text-muted-foreground">{t("team.field.peersHint")}</div>
            </div>
          </Field>

          <Field label={t("team.field.budget")}>
            <div className="grid grid-cols-3 gap-2">
              <NumberField
                label={t("team.field.maxTokens")}
                value={draft.budget.max_tokens}
                onChange={(v) => patch({ budget: { ...draft.budget, max_tokens: v } })}
              />
              <NumberField
                label={t("team.field.maxSteps")}
                value={draft.budget.max_steps}
                onChange={(v) => patch({ budget: { ...draft.budget, max_steps: v } })}
              />
              <NumberField
                label={t("team.field.timeout")}
                value={draft.budget.timeout_secs}
                onChange={(v) => patch({ budget: { ...draft.budget, timeout_secs: v } })}
              />
            </div>
          </Field>
        </div>

        <div className="flex items-center justify-between border-t border-border px-4 py-3">
          <button
            type="button"
            onClick={() => {
              void askConfirm(t("team.deleteWorkerConfirm", { name: draft.name || "—" })).then(
                (ok) => {
                  if (ok) onDelete();
                }
              );
            }}
            className="rounded px-3 py-1.5 text-xs text-destructive hover:bg-destructive/10"
          >
            {t("team.deleteWorker")}
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-input px-3 py-1.5 text-xs hover:bg-muted"
            >
              {t("team.cancel")}
            </button>
            <button
              type="button"
              onClick={() => onSave(draft)}
              className="rounded bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:opacity-90"
            >
              {t("team.save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="text-xs">
      <span className="mb-1 block text-muted-foreground">{label}</span>
      <input
        type="number"
        min={1}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n > 0) onChange(Math.floor(n));
        }}
        className={cn("w-full rounded border border-input bg-background px-2 py-1 text-xs")}
      />
    </label>
  );
}
