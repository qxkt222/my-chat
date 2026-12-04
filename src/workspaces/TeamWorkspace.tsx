// workspaces/TeamWorkspace.tsx — 团队工作区
//
// 左：团队选择 + 经理设置 + 子智能体列表
// 右：与经理的对话（子体活动折叠在卡片里）
//
// 界面只负责「看见」和「配置」。谁派给谁、什么时候停，全在 Rust。

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { TeamConfig, TeamMessage, WorkerSpec } from "@/types";
import { useTeamStore } from "@/stores/useTeamStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { WorkerEditor } from "@/components/team/WorkerEditor";
import { WorkerRunCard } from "@/components/team/WorkerRunCard";
import { MessageRenderer } from "@/components/chat/MessageRenderer";
import { askConfirm } from "@/components/ui/ConfirmDialog";

function nowIso(): string {
  return new Date().toISOString();
}

function newWorker(): WorkerSpec {
  return {
    id: crypto.randomUUID(),
    name: "",
    description: "",
    system_prompt: "",
    model: "",
    skills: [],
    mcp_tools: [],
    can_talk_to: [],
    budget: { max_tokens: 32000, max_steps: 8, timeout_secs: 300 },
    persistent: false,
    enabled: true,
  };
}

export function TeamWorkspace() {
  const t = useT();
  const teams = useTeamStore((s) => s.teams);
  const activeTeamId = useTeamStore((s) => s.activeTeamId);
  const messages = useTeamStore((s) => s.messages);
  const running = useTeamStore((s) => s.running);
  const proposals = useTeamStore((s) => s.proposals);
  const error = useTeamStore((s) => s.error);
  const load = useTeamStore((s) => s.load);
  const setActive = useTeamStore((s) => s.setActive);
  const createTeam = useTeamStore((s) => s.createTeam);
  const save = useTeamStore((s) => s.save);
  const remove = useTeamStore((s) => s.remove);
  const send = useTeamStore((s) => s.send);
  const cancel = useTeamStore((s) => s.cancel);
  const promote = useTeamStore((s) => s.promote);
  const dismissProposal = useTeamStore((s) => s.dismissProposal);

  const models = useSettingsStore((s) => s.models);

  const [input, setInput] = useState("");
  const [editor, setEditor] = useState<WorkerSpec | null>(null);
  const [asideOpen, setAsideOpen] = useState(true);
  const [managerOpen, setManagerOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const team = useMemo(
    () => teams.find((x) => x.id === activeTeamId) ?? null,
    [teams, activeTeamId]
  );

  useEffect(() => {
    load().catch((e: unknown) => setLocalError(t("team.loadFailed", { error: String(e) })));
  }, [load, t]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, running]);

  const persistTeam = (patch: Partial<TeamConfig>) => {
    if (!team) return;
    save({ ...team, ...patch, updated_at: nowIso() }).catch((e: unknown) =>
      setLocalError(t("team.saveFailed", { error: String(e) }))
    );
  };

  const submit = () => {
    const text = input.trim();
    if (!text || running) return;
    setInput("");
    void send(text);
  };

  // store 里的 error 已经是后端给的原文，localError 已经是拼好的用户文案
  const showError = error ?? localError;

  return (
    <div className="flex h-full overflow-hidden">
      {/* ── 左栏：配置 ─────────────────────────── */}
      <aside
        className={cn(
          "flex shrink-0 flex-col border-r border-border",
          asideOpen ? "w-72" : "w-10 items-center"
        )}
      >
        {!asideOpen && (
          <button
            type="button"
            onClick={() => setAsideOpen(true)}
            className="mt-2 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
            title={t("team.expandAside")}
            aria-label={t("team.expandAside")}
          >
            ›
          </button>
        )}

        {asideOpen && (
          <>
            <div className="space-y-2 border-b border-border p-3">
              <div className="flex items-center gap-2">
                <select
                  value={activeTeamId ?? ""}
                  onChange={(e) => setActive(e.target.value || null)}
                  className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-sm"
                >
                  {teams.length === 0 && <option value="">{t("team.noTeams")}</option>}
                  {teams.map((tm) => (
                    <option key={tm.id} value={tm.id}>
                      {tm.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setCreating((v) => !v)}
                  className="shrink-0 rounded border border-input px-2 py-1 text-xs hover:bg-muted"
                  title={t("team.newTeam")}
                >
                  +
                </button>
                <button
                  type="button"
                  onClick={() => setAsideOpen(false)}
                  className="shrink-0 rounded border border-input px-2 py-1 text-xs hover:bg-muted"
                  title={t("team.collapseAside")}
                  aria-label={t("team.collapseAside")}
                >
                  ‹
                </button>
              </div>

              {creating && (
                <div className="flex gap-2">
                  <input
                    autoFocus
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={t("team.teamName")}
                    className="min-w-0 flex-1 rounded border border-input bg-background px-2 py-1 text-xs"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && newName.trim()) {
                        void createTeam(newName.trim());
                        setNewName("");
                        setCreating(false);
                      }
                    }}
                  />
                </div>
              )}

              {team && (
                <button
                  type="button"
                  onClick={() => setManagerOpen((v) => !v)}
                  className={cn(
                    "flex w-full items-center justify-between rounded px-2 py-1.5 text-xs",
                    team.manager.model
                      ? "bg-muted/40 hover:bg-muted"
                      : "border border-amber-500/50 bg-amber-500/10 text-amber-600"
                  )}
                >
                  <span className="font-medium">{t("team.manager")}</span>
                  <span className="truncate text-muted-foreground">
                    {team.manager.model || t("team.managerModelMissing")}
                  </span>
                </button>
              )}

              {team && managerOpen && (
                <div className="space-y-2 rounded border border-border p-2">
                  <div className="text-[11px] text-muted-foreground">{t("team.managerHint")}</div>
                  <select
                    value={team.manager.model}
                    onChange={(e) =>
                      persistTeam({ manager: { ...team.manager, model: e.target.value } })
                    }
                    className="w-full rounded border border-input bg-background px-2 py-1 text-xs"
                  >
                    <option value="">—</option>
                    {models.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name}（{m.model}）
                      </option>
                    ))}
                  </select>
                  <textarea
                    value={team.manager.system_prompt}
                    onChange={(e) =>
                      persistTeam({ manager: { ...team.manager, system_prompt: e.target.value } })
                    }
                    rows={3}
                    placeholder="…"
                    className="w-full resize-y rounded border border-input bg-background px-2 py-1 text-xs"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-b border-border px-3 py-2">
              <span className="text-xs font-semibold">{t("team.workers")}</span>
              {team && (
                <button
                  type="button"
                  onClick={() => setEditor({ ...newWorker(), name: "", description: "" })}
                  className="rounded border border-input px-2 py-0.5 text-xs hover:bg-muted"
                >
                  {t("team.addWorker")}
                </button>
              )}
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {team?.workers.length === 0 && (
                <div className="px-2 py-4 text-xs text-muted-foreground">
                  {t("team.emptyWorkers")}
                </div>
              )}
              {team?.workers.map((w) => {
                const disabled = w.enabled === false;
                const label = w.name || "—";
                return (
                  <div
                    key={w.id}
                    className={cn("flex items-center gap-1 rounded px-1", disabled && "opacity-50")}
                  >
                    <button
                      type="button"
                      onClick={() => setEditor(w)}
                      className="min-w-0 flex-1 rounded px-1 py-1.5 text-left text-xs hover:bg-muted"
                    >
                      <div className="flex items-center gap-1">
                        <span className="font-medium">{label}</span>
                        {disabled && (
                          <span className="text-[10px] text-muted-foreground">
                            {t("team.disabled")}
                          </span>
                        )}
                        <span className="ml-auto text-[10px] text-muted-foreground">
                          {w.persistent ? t("team.persistent") : t("team.temporary")}
                        </span>
                      </div>
                      {w.description && (
                        <div className="truncate text-[11px] text-muted-foreground">
                          {w.description}
                        </div>
                      )}
                    </button>
                    <input
                      type="checkbox"
                      checked={!disabled}
                      onChange={() => {
                        persistTeam({
                          workers: (team?.workers ?? []).map((x) =>
                            x.id === w.id ? { ...x, enabled: x.enabled === false } : x
                          ),
                        });
                      }}
                      aria-label={t("team.enabledToggle", { name: label })}
                      title={t("team.enabledToggle", { name: label })}
                      className="shrink-0 accent-primary"
                    />
                  </div>
                );
              })}
            </div>

            {team && (
              <div className="border-t border-border p-2">
                <button
                  type="button"
                  onClick={() => {
                    void askConfirm(t("team.deleteTeamConfirm", { name: team.name })).then((ok) => {
                      if (ok) void remove(team.id);
                    });
                  }}
                  className="text-xs text-destructive hover:underline"
                >
                  {t("team.delete")}
                </button>
              </div>
            )}
          </>
        )}
      </aside>

      {/* ── 右栏：对话 ─────────────────────────── */}
      <section className="flex min-w-0 flex-1 flex-col">
        {showError && (
          <div className="border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-xs text-destructive">
            {showError}
          </div>
        )}

        {team && models.length === 0 && (
          <div className="border-b border-amber-500/40 bg-amber-500/5 px-4 py-2 text-xs text-amber-600">
            {t("team.noModels")}
          </div>
        )}

        {!team ? (
          <div className="flex flex-1 items-center justify-center px-6 text-center">
            <div>
              <div className="mb-2 text-sm font-medium">{t("team.noTeams")}</div>
              <div className="text-xs text-muted-foreground">{t("team.noTeamsHint")}</div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
              {messages.length === 0 && (
                <div className="mt-8 text-center text-xs text-muted-foreground">
                  {t("team.emptyChat")}
                </div>
              )}
              {messages.map((m) => {
                // 运行时系统提示（步数/预算/超时中止）：居中灰字，不套气泡。
                if (m.role === "system") {
                  return (
                    <div key={m.id} className="text-center text-xs text-muted-foreground">
                      {m.text}
                    </div>
                  );
                }
                return <TeamMessageBubble key={m.id} message={m} />;
              })}
              {running && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-primary" />
                  {t("team.workerRunning")}
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            {proposals.map((p) => {
              const name = team.workers.find((w) => w.id === p.workerId)?.name ?? p.workerId;
              return (
                <div
                  key={p.workerId}
                  className="mx-4 mb-2 rounded border border-primary/40 bg-primary/5 px-3 py-2 text-xs"
                >
                  <div className="font-medium">{t("team.proposalTitle", { name })}</div>
                  <div className="mt-0.5 text-muted-foreground">
                    {t("team.proposalReason", { reason: p.reason })}
                  </div>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => void promote(p.workerId)}
                      className="rounded bg-primary px-2 py-1 text-primary-foreground"
                    >
                      {t("team.proposalAccept")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void dismissProposal(p.workerId)}
                      className="rounded border border-input px-2 py-1"
                    >
                      {t("team.proposalReject")}
                    </button>
                  </div>
                </div>
              );
            })}

            <div className="border-t border-border p-3">
              <div className="flex items-end gap-2">
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={t("team.placeholder")}
                  rows={2}
                  disabled={running || !team.manager.model}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  className="min-h-[44px] flex-1 resize-none rounded border border-input bg-background px-3 py-2 text-sm disabled:opacity-60"
                />
                {running ? (
                  <button
                    type="button"
                    onClick={cancel}
                    className="rounded border border-destructive/50 px-3 py-2 text-sm text-destructive hover:bg-destructive/10"
                  >
                    {t("team.stop")}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={submit}
                    disabled={!input.trim() || !team.manager.model}
                    className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50"
                  >
                    {t("team.send")}
                  </button>
                )}
              </div>
              {!team.manager.model && (
                <div className="mt-1 text-[11px] text-amber-600">
                  {t("team.managerModelMissing")}
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {editor && team && (
        <WorkerEditor
          worker={editor}
          peers={team.workers.filter((w) => w.id !== editor.id)}
          isNew={!team.workers.some((w) => w.id === editor.id)}
          onClose={() => setEditor(null)}
          onDelete={() => {
            persistTeam({ workers: team.workers.filter((w) => w.id !== editor.id) });
            setEditor(null);
          }}
          onSave={(w) => {
            const exists = team.workers.some((x) => x.id === w.id);
            const workers = exists
              ? team.workers.map((x) => (x.id === w.id ? w : x))
              : [...team.workers, w];
            persistTeam({ workers });
            setEditor(null);
          }}
        />
      )}
    </div>
  );
}

/** 气泡时间戳：HH:MM，小字、不抢视线。 */
function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

/**
 * 单条对话气泡。用户消息保持纯文本（与输入观感一致）；经理消息走 markdown
 * 渲染，并在右上角提供整条复制。复制状态是逐条独立的，所以放在组件内。
 */
function TeamMessageBubble({ message: m }: { message: TeamMessage }) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  const isUser = m.role === "user";

  const copy = () => {
    navigator.clipboard
      .writeText(m.text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => undefined);
  };

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div className={cn("max-w-[80%] space-y-1", isUser ? "items-end" : "items-start")}>
        {m.text && (
          <div className="group relative">
            {isUser ? (
              <div className="whitespace-pre-wrap break-words rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">
                {m.text}
              </div>
            ) : (
              <>
                <div className="rounded-lg bg-muted px-3 py-2 pr-9 text-sm">
                  <MessageRenderer content={m.text} />
                </div>
                <button
                  type="button"
                  onClick={copy}
                  title={t("chat.copy")}
                  aria-label={t("chat.copy")}
                  data-copied={copied ? "true" : "false"}
                  className="absolute right-1 top-1 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-background/80 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-green-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </>
            )}
          </div>
        )}
        <div
          className={cn("text-[10px] text-muted-foreground", isUser ? "text-right" : "text-left")}
        >
          {formatClock(m.createdAt)}
        </div>
        {m.workers && m.workers.length > 0 && (
          <div className="space-y-1">
            {m.workers.map((w) => (
              <WorkerRunCard key={w.runId} record={w} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
