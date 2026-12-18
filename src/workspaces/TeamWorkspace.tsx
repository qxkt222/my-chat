// workspaces/TeamWorkspace.tsx — 团队工作区
//
// 布局（docs/ui-redesign.md §4.4）：团队列表（200px）+ 子体/配置（240px）+ 消息区。
// 界面只负责「看见」和「配置」。谁派给谁、什么时候停，全在 Rust。
//
// 对话历史通过 team_save_message / team_list_messages 落库；后端未就绪时
// wrapper 返回安全默认值，这里照常可用（只是刷新后历史为空）。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import type { TeamConfig, TeamMessage, WorkerSpec } from "@/types";
import { useTeamStore } from "@/stores/useTeamStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { WorkerEditor } from "@/components/team/WorkerEditor";
import { WorkerRunCard } from "@/components/team/WorkerRunCard";
import { MessageRenderer } from "@/components/chat/MessageRenderer";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Badge, StatusDot } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { ListRow } from "@/components/ui/ListRow";
import { LoadingState } from "@/components/ui/LoadingState";
import { SearchInput } from "@/components/ui/SearchInput";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";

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
  const runningTeamId = useTeamStore((s) => s.runningTeamId);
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
  const historyLoading = useTeamStore((s) => s.historyLoading);

  const models = useSettingsStore((s) => s.models);

  const [input, setInput] = useState("");
  const [editor, setEditor] = useState<WorkerSpec | null>(null);
  const [configOpen, setConfigOpen] = useState(true);
  const [teamSearch, setTeamSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const team = useMemo(
    () => teams.find((x) => x.id === activeTeamId) ?? null,
    [teams, activeTeamId]
  );

  const visibleTeams = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    return q ? teams.filter((tm) => tm.name.toLowerCase().includes(q)) : teams;
  }, [teams, teamSearch]);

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
  const managerMissing = !!team && !team.manager.model;

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-canvas" data-testid="team-workspace">
      <header className="flex shrink-0 items-center justify-between gap-sp-3 border-b border-line bg-surface px-sp-5 py-sp-3">
        <div className="min-w-0">
          <h2 className="truncate text-fs-18 font-semibold leading-lh-tight text-ink">
            {t("team.title")}
          </h2>
          <p className="mt-sp-1 truncate text-fs-12 text-ink-mute">{t("team.noTeamsHint")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-sp-2">
          {running && (
            <Badge tone="blue">
              <StatusDot tone="blue" pulse />
              {t("team.workerRunning")}
            </Badge>
          )}
          <IconButton
            icon={configOpen ? <PanelRightClose /> : <PanelRightOpen />}
            label={configOpen ? "收起子体配置" : "展开子体配置"}
            size="sm"
            onClick={() => setConfigOpen((v) => !v)}
          />
        </div>
      </header>

      {showError && (
        <div className="shrink-0 border-b border-danger bg-danger-bg px-sp-5 py-sp-2 text-fs-12 text-danger">
          {showError}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* ── 团队列表（200px） ─────────────────────────── */}
        <aside className="flex w-[200px] shrink-0 flex-col border-r border-line bg-surface">
          <div className="space-y-sp-2 border-b border-line p-sp-3">
            <div className="flex items-center gap-sp-2">
              <Users className="h-4 w-4 text-blue-500" aria-hidden="true" />
              <span className="text-fs-13 font-semibold text-ink">团队</span>
              <span className="ml-auto text-fs-11 text-ink-mute">{teams.length}</span>
            </div>
            <SearchInput
              value={teamSearch}
              onChange={setTeamSearch}
              placeholder="搜索团队"
              ariaLabel="搜索团队"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-sp-1">
            {visibleTeams.length === 0 && (
              <p className="px-sp-3 py-sp-4 text-center text-fs-12 text-ink-mute">
                {t("team.noTeams")}
              </p>
            )}
            {visibleTeams.map((tm) => (
              <ListRow
                key={tm.id}
                active={tm.id === activeTeamId}
                title={tm.name}
                meta={`${tm.workers.length} 个子体`}
                leading={<Users className="h-3.5 w-3.5" />}
                onClick={() => setActive(tm.id)}
                actions={
                  runningTeamId === tm.id ? (
                    <StatusDot tone="blue" pulse label={t("team.workerRunning")} />
                  ) : undefined
                }
              />
            ))}
          </div>

          <div className="border-t border-line p-sp-3">
            {creating ? (
              <div className="space-y-sp-2">
                <Input
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={t("team.teamName")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && newName.trim()) {
                      void createTeam(newName.trim());
                      setNewName("");
                      setCreating(false);
                    }
                  }}
                />
                <div className="flex gap-sp-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      if (!newName.trim()) return;
                      void createTeam(newName.trim());
                      setNewName("");
                      setCreating(false);
                    }}
                  >
                    {t("team.save")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>
                    {t("team.cancel")}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                icon={<Plus />}
                onClick={() => setCreating(true)}
                className="w-full"
              >
                {t("team.newTeam")}
              </Button>
            )}
          </div>
        </aside>

        {/* ── 子体配置（240px，可折叠） ─────────────────── */}
        {configOpen && (
          <aside className="flex w-[240px] shrink-0 flex-col border-r border-line bg-surface">
            {!team ? (
              <p className="px-sp-4 py-sp-5 text-center text-fs-12 text-ink-mute">先选择一个团队</p>
            ) : (
              <>
                <div className="space-y-sp-2 border-b border-line p-sp-3">
                  <div className="flex items-center justify-between">
                    <span className="text-fs-13 font-semibold text-ink">{t("team.manager")}</span>
                    {managerMissing && (
                      <Badge tone="warning">{t("team.managerModelMissing")}</Badge>
                    )}
                  </div>
                  <Select
                    aria-label={t("team.manager")}
                    value={team.manager.model}
                    onChange={(v) => persistTeam({ manager: { ...team.manager, model: v } })}
                    options={[
                      { value: "", label: "—" },
                      ...models.map((m) => ({ value: m.name, label: `${m.name}（${m.model}）` })),
                    ]}
                  />
                  <Textarea
                    value={team.manager.system_prompt}
                    onChange={(e) =>
                      persistTeam({
                        manager: { ...team.manager, system_prompt: e.target.value },
                      })
                    }
                    rows={3}
                    placeholder={t("team.managerHint")}
                    className="min-h-[64px] resize-y"
                  />
                </div>

                <div className="flex items-center justify-between border-b border-line px-sp-3 py-sp-2">
                  <span className="text-fs-13 font-semibold text-ink">{t("team.workers")}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Plus />}
                    onClick={() => setEditor({ ...newWorker(), name: "", description: "" })}
                  >
                    {t("team.addWorker")}
                  </Button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-sp-1">
                  {team.workers.length === 0 && (
                    <p className="px-sp-3 py-sp-4 text-center text-fs-12 text-ink-mute">
                      {t("team.emptyWorkers")}
                    </p>
                  )}
                  {team.workers.map((w) => {
                    const disabled = w.enabled === false;
                    const label = w.name || "—";
                    return (
                      <ListRow
                        key={w.id}
                        title={label}
                        meta={
                          disabled
                            ? t("team.disabled")
                            : w.description ||
                              (w.persistent ? t("team.persistent") : t("team.temporary"))
                        }
                        onClick={() => setEditor(w)}
                        className={cn(disabled && "opacity-60")}
                        actions={
                          <>
                            <Switch
                              checked={!disabled}
                              onChange={() =>
                                persistTeam({
                                  workers: (team.workers ?? []).map((x) =>
                                    x.id === w.id ? { ...x, enabled: x.enabled === false } : x
                                  ),
                                })
                              }
                              ariaLabel={t("team.enabledToggle", { name: label })}
                              size="sm"
                            />
                            <IconButton
                              icon={<Pencil />}
                              label={t("team.editWorker")}
                              size="sm"
                              onClick={() => setEditor(w)}
                            />
                          </>
                        }
                      />
                    );
                  })}
                </div>

                <div className="border-t border-line p-sp-3">
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 />}
                    onClick={() => {
                      void askConfirm(t("team.deleteTeamConfirm", { name: team.name })).then(
                        (ok) => {
                          if (ok) void remove(team.id);
                        }
                      );
                    }}
                    className="w-full"
                  >
                    {t("team.delete")}
                  </Button>
                </div>
              </>
            )}
          </aside>
        )}

        {/* ── 消息区 ───────────────────────────────────── */}
        <section className="flex min-w-0 flex-1 flex-col bg-canvas">
          {!team ? (
            <div className="flex flex-1 items-center justify-center p-sp-6">
              <EmptyState
                icon={<Users className="h-6 w-6" />}
                title={t("team.noTeams")}
                description={t("team.noTeamsHint")}
                action={
                  <Button size="sm" icon={<Plus />} onClick={() => setCreating(true)}>
                    {t("team.newTeam")}
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              {models.length === 0 && (
                <div className="shrink-0 border-b border-warning bg-warning-bg px-sp-5 py-sp-2 text-fs-12 text-warning">
                  {t("team.noModels")}
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-y-auto px-sp-5 py-sp-4">
                {historyLoading && messages.length === 0 && (
                  <LoadingState message="正在读取对话历史…" />
                )}
                {!historyLoading && messages.length === 0 && (
                  <div className="mt-sp-6">
                    <EmptyState title={t("team.emptyChat")} />
                  </div>
                )}
                <div className="space-y-sp-4">
                  {messages.map((m) => {
                    // 运行时系统提示（步数/预算/超时中止）：居中灰字，不套气泡。
                    if (m.role === "system") {
                      return (
                        <div key={m.id} className="text-center text-fs-12 text-ink-mute">
                          {m.text}
                        </div>
                      );
                    }
                    return <TeamMessageBubble key={m.id} message={m} />;
                  })}
                  {running && (
                    <div className="flex items-center gap-sp-2 text-fs-12 text-ink-mute">
                      <StatusDot tone="blue" pulse />
                      {t("team.workerRunning")}
                    </div>
                  )}
                  <div ref={bottomRef} />
                </div>
              </div>

              {proposals.map((p) => {
                const name = team.workers.find((w) => w.id === p.workerId)?.name ?? p.workerId;
                return (
                  <div
                    key={p.workerId}
                    className="mx-sp-4 mb-sp-2 rounded-[var(--radius-sm)] border border-blue-200 bg-blue-50 px-sp-3 py-sp-2 text-fs-12"
                  >
                    <div className="font-medium text-ink">{t("team.proposalTitle", { name })}</div>
                    <div className="mt-0.5 text-ink-mute">
                      {t("team.proposalReason", { reason: p.reason })}
                    </div>
                    <div className="mt-sp-2 flex gap-sp-2">
                      <Button size="sm" onClick={() => void promote(p.workerId)}>
                        {t("team.proposalAccept")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void dismissProposal(p.workerId)}
                      >
                        {t("team.proposalReject")}
                      </Button>
                    </div>
                  </div>
                );
              })}

              <div className="shrink-0 border-t border-line bg-surface p-sp-3">
                <div className="mx-auto flex max-w-4xl items-end gap-sp-2">
                  <Textarea
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={t("team.placeholder")}
                    rows={2}
                    disabled={running || managerMissing}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        submit();
                      }
                    }}
                    className="min-h-[52px] flex-1 resize-none"
                  />
                  {running ? (
                    <Button variant="danger" onClick={cancel}>
                      {t("team.stop")}
                    </Button>
                  ) : (
                    <Button onClick={submit} disabled={!input.trim() || managerMissing}>
                      {t("team.send")}
                    </Button>
                  )}
                </div>
                {managerMissing && (
                  <div className="mx-auto mt-sp-1 max-w-4xl text-fs-11 text-warning">
                    {t("team.managerModelMissing")}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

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
    </section>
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
      <div className={cn("max-w-[80%] space-y-sp-1", isUser ? "items-end" : "items-start")}>
        {m.text && (
          <div className="group relative">
            {isUser ? (
              <div className="whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-blue-500 px-sp-3 py-sp-2 text-fs-13 text-on-accent">
                {m.text}
              </div>
            ) : (
              <>
                <div className="rounded-[var(--radius-md)] bg-surface-2 px-sp-3 py-sp-2 pr-sp-6 text-fs-13 text-ink">
                  <MessageRenderer content={m.text} />
                </div>
                <button
                  type="button"
                  onClick={copy}
                  title={t("chat.copy")}
                  aria-label={t("chat.copy")}
                  data-copied={copied ? "true" : "false"}
                  className="absolute right-sp-1 top-sp-1 rounded p-sp-1 text-ink-mute opacity-0 transition-opacity hover:bg-surface hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-success" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </>
            )}
          </div>
        )}
        <div className={cn("text-fs-11 text-ink-mute", isUser ? "text-right" : "text-left")}>
          {formatClock(m.createdAt)}
        </div>
        {m.workers && m.workers.length > 0 && (
          <div className="space-y-sp-1">
            {m.workers.map((w) => (
              <WorkerRunCard key={w.runId} record={w} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
