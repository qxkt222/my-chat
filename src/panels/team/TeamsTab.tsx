// panels/team/TeamsTab.tsx — 「团队」页签：AgentTeam 列表 + 新建/编辑（成员↔preset 映射、预算、启动模板）。
// 数据面：teams ns（listAgentTeams / putAgentTeam / deleteAgentTeam / listPresets / listLegacyTeams）
// 与 DSH 原生 session/list（绑定已有根会话）、agentPresets/read（只读查看 preset 定义）。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Eye, EyeOff, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { Button, Checkbox, Input } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import type { PanelNavigate } from "../types";
import * as api from "./api";
import * as logic from "./logic";
import { ErrorNotice } from "./ErrorNotice";
import type { TeamT } from "./i18n";
import type {
  AgentTeam,
  AgentTeamDraft,
  AgentTeamMember,
  PresetDocument,
  PresetRow,
  SessionRow,
  TeamBudget,
} from "./types";
import css from "./team.module.css";

export interface TeamsTabProps {
  kernel: KernelClient;
  t: TeamT;
  navigate: PanelNavigate;
  teams: AgentTeam[];
  presets: PresetRow[];
  status: "loading" | "ready" | "error";
  error: unknown;
  reload: () => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onTeamSaved: (team: AgentTeam) => void;
  onTeamDeleted: (id: string) => void;
  onOpenRuntime: (id: string) => void;
}

function cloneTeam(team: AgentTeam): AgentTeamDraft {
  return {
    ...team,
    budget: { ...team.budget },
    members: team.members.map((m) => ({
      ...m,
      budget: { ...m.budget },
      skills: [...m.skills],
      tools: [...m.tools],
    })),
  };
}

/** 保证当前值在选项里（preset 列表失败或旧数据里出现了列表外的 id 时仍可选）。 */
function withCurrentPreset(rows: PresetRow[], current: string): PresetRow[] {
  if (current === "" || rows.some((r) => r.id === current)) return rows;
  return [
    { id: current, name: null, description: null, order: null, broken: null, isDefault: false },
    ...rows,
  ];
}

interface BudgetFieldsProps {
  idPrefix: string;
  budget: TeamBudget;
  onChange: (next: TeamBudget) => void;
  t: TeamT;
}

function BudgetFields({ idPrefix, budget, onChange, t }: BudgetFieldsProps): ReactNode {
  const set = (key: keyof TeamBudget, raw: string): void => {
    const parsed =
      key === "maxCostUsd" ? logic.parseNullableNumber(raw) : logic.parseNullableInt(raw);
    if (!parsed.ok) return;
    onChange({ ...budget, [key]: parsed.value });
  };
  return (
    <div className={css.budgetGrid}>
      <label className={css.field}>
        <span className={css.label}>
          {t("panel.team.teams.budgetMaxTokens")} · {t("panel.team.teams.budgetUnlimited")}
        </span>
        <Input
          type="number"
          min={0}
          step={1}
          data-testid={`${idPrefix}-tokens`}
          value={logic.formatNumberInput(budget.maxTokens)}
          onChange={(e) => set("maxTokens", e.target.value)}
        />
      </label>
      <label className={css.field}>
        <span className={css.label}>
          {t("panel.team.teams.budgetMaxTurns")} · {t("panel.team.teams.budgetUnlimited")}
        </span>
        <Input
          type="number"
          min={0}
          step={1}
          data-testid={`${idPrefix}-turns`}
          value={logic.formatNumberInput(budget.maxTurns)}
          onChange={(e) => set("maxTurns", e.target.value)}
        />
      </label>
      <label className={css.field}>
        <span className={css.label}>
          {t("panel.team.teams.budgetMaxCost")} · {t("panel.team.teams.budgetUnlimited")}
        </span>
        <Input
          type="number"
          min={0}
          step="0.01"
          data-testid={`${idPrefix}-cost`}
          value={logic.formatNumberInput(budget.maxCostUsd)}
          onChange={(e) => set("maxCostUsd", e.target.value)}
        />
      </label>
    </div>
  );
}

export function TeamsTab(props: TeamsTabProps): ReactNode {
  const { kernel, t, navigate, teams, presets, status, error, reload, selectedId, onSelect } =
    props;
  // 草稿模型：`editing !== null` 即「有未保存的修改」（新建 / 改动已保存团队都进入编辑态）；
  // 否则表单直接展示已保存团队（派生，不在 effect 里同步 setState）。
  const [editing, setEditing] = useState<{ draft: AgentTeamDraft; isNew: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [actionError, setActionError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [sessionsFailed, setSessionsFailed] = useState(false);
  const [legacyCount, setLegacyCount] = useState(0);
  const [docIndex, setDocIndex] = useState<number | null>(null);
  const [presetDoc, setPresetDoc] = useState<PresetDocument | null>(null);
  const [presetDocError, setPresetDocError] = useState<string | null>(null);

  const options = useMemo(() => logic.presetOptions(presets), [presets]);
  const savedTeam = selectedId !== null ? (teams.find((x) => x.id === selectedId) ?? null) : null;
  const draft: AgentTeamDraft | null =
    editing !== null ? editing.draft : savedTeam !== null ? cloneTeam(savedTeam) : null;
  const isNew = editing !== null ? editing.isNew : false;
  const dirty = editing !== null;

  // 会话列表（绑定已有根会话；失败不致命，退回手动输入）。
  useEffect(() => {
    let stale = false;
    api.listSessions(kernel).then(
      (rows) => {
        if (stale) return;
        setSessions(rows.filter((r) => r.origin !== "subagent" && r.origin !== "side"));
        setSessionsFailed(false);
      },
      () => {
        if (!stale) setSessionsFailed(true);
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel]);

  // 旧团队数量（迁移数据提示；非致命）。
  useEffect(() => {
    let stale = false;
    api.listLegacyTeams(kernel).then(
      (rows) => {
        if (!stale) setLegacyCount(rows.length);
      },
      () => undefined
    );
    return () => {
      stale = true;
    };
  }, [kernel]);

  const resetMessages = useCallback(() => {
    setFormErrors([]);
    setActionError(null);
    setNotice(null);
    setConfirmDelete(false);
  }, []);

  const handleSelect = (id: string): void => {
    setEditing(null);
    setDocIndex(null);
    setPresetDoc(null);
    setPresetDocError(null);
    resetMessages();
    onSelect(id);
  };

  const handleNew = (): void => {
    const id = logic.makeTeamId(
      "",
      teams.map((x) => x.id)
    );
    setEditing({ draft: logic.blankTeam(id), isNew: true });
    setDocIndex(null);
    setPresetDoc(null);
    setPresetDocError(null);
    resetMessages();
    onSelect(null);
  };

  /** 对当前草稿做一次改动；已保存团队在首次改动时才进入编辑态。 */
  const mutateDraft = (fn: (base: AgentTeamDraft) => AgentTeamDraft): void => {
    setEditing((prev) => {
      const base =
        prev !== null
          ? prev
          : savedTeam !== null
            ? { draft: cloneTeam(savedTeam), isNew: false }
            : null;
      if (base === null) return prev;
      return { draft: fn(base.draft), isNew: base.isNew };
    });
  };

  const updateDraft = (patch: Partial<AgentTeamDraft>): void => {
    mutateDraft((base) => ({ ...base, ...patch }));
  };

  const updateMember = (index: number, patch: Partial<AgentTeamMember>): void => {
    mutateDraft((base) => ({
      ...base,
      members: base.members.map((m, i) => (i === index ? { ...m, ...patch } : m)),
    }));
  };

  const addMember = (): void => {
    const fallbackPreset = options[0]?.id ?? logic.DEFAULT_ROOT_PRESET;
    mutateDraft((base) => ({
      ...base,
      members: [...base.members, logic.blankMember(base.members.length, fallbackPreset)],
    }));
  };

  const removeMember = (index: number): void => {
    mutateDraft((base) => ({ ...base, members: base.members.filter((_, i) => i !== index) }));
    setDocIndex((prev) =>
      prev === index ? null : prev !== null && prev > index ? prev - 1 : prev
    );
  };

  const handleReset = (): void => {
    setEditing(null);
    setDocIndex(null);
    setPresetDoc(null);
    setPresetDocError(null);
    resetMessages();
  };

  const handleSave = (): void => {
    if (draft === null || busy) return;
    const knownIds = teams.map((x) => x.id);
    const errors = logic.validateTeamDraft(draft, { existingIds: knownIds, isNew });
    setFormErrors(errors);
    setActionError(null);
    setNotice(null);
    if (errors.length > 0) return;
    setBusy(true);
    api.putAgentTeam(kernel, draft).then(
      (saved) => {
        setBusy(false);
        setEditing(null);
        setDocIndex(null);
        setPresetDoc(null);
        props.onTeamSaved(saved);
        onSelect(saved.id);
        setNotice(t("panel.team.teams.saved"));
      },
      (err: unknown) => {
        setBusy(false);
        setActionError(err);
      }
    );
  };

  const handleDelete = (): void => {
    if (draft === null || busy || isNew) return;
    setBusy(true);
    api.deleteAgentTeam(kernel, draft.id).then(
      () => {
        setBusy(false);
        setConfirmDelete(false);
        setEditing(null);
        setDocIndex(null);
        setPresetDoc(null);
        props.onTeamDeleted(draft.id);
        onSelect(null);
        setNotice(t("panel.team.teams.deleted"));
      },
      (err: unknown) => {
        setBusy(false);
        setActionError(err);
      }
    );
  };

  const togglePresetDoc = (index: number, preset: string): void => {
    if (docIndex === index) {
      setDocIndex(null);
      setPresetDoc(null);
      setPresetDocError(null);
      return;
    }
    setDocIndex(index);
    setPresetDoc(null);
    setPresetDocError(null);
    api.readAgentPreset(kernel, preset).then(
      (doc) => {
        setPresetDoc(doc);
      },
      (err: unknown) => {
        setPresetDocError(logic.errorMessageOf(err));
      }
    );
  };

  if (status === "loading" && teams.length === 0) {
    return (
      <div className={css.body} data-testid="team-teams-tab">
        <LoadingState label={t("panel.team.loading")} testId="team-teams-loading" />
      </div>
    );
  }

  if (status === "error" && teams.length === 0) {
    return (
      <div className={css.body} data-testid="team-teams-tab">
        <ErrorState
          title={t("panel.team.loadFailed")}
          message={logic.errorMessageOf(error)}
          {...(logic.extractErrorCode(error) !== "" ? { code: logic.extractErrorCode(error) } : {})}
          testId="team-teams-error"
          actions={
            <Button variant="outline" size="sm" data-testid="team-teams-retry" onClick={reload}>
              {t("panel.team.retry")}
            </Button>
          }
        />
      </div>
    );
  }

  const effective = draft !== null ? logic.effectiveBudget(draft) : null;
  const presetChoices = draft !== null ? withCurrentPreset(options, draft.rootPreset) : options;
  const rootSessionValue = draft?.rootSessionId ?? "";
  const rootSessionOptions = (() => {
    const ids = sessions.map((s) => s.sessionId);
    const extra =
      rootSessionValue !== "" && !ids.includes(rootSessionValue)
        ? [
            {
              sessionId: rootSessionValue,
              title: null as string | null,
              agentPreset: null as string | null,
            },
          ]
        : [];
    return [
      ...extra,
      ...sessions.map((s) => ({
        sessionId: s.sessionId,
        title: s.title,
        agentPreset: s.agentPreset,
      })),
    ];
  })();

  return (
    <div className={css.body} data-testid="team-teams-tab">
      <div className={css.split}>
        <aside className={css.sidebar}>
          <div className={css.toolbar}>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={14} />}
              data-testid="team-new"
              onClick={handleNew}
            >
              {t("panel.team.teams.new")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw size={14} />}
              data-testid="team-teams-refresh"
              onClick={reload}
            >
              {t("panel.team.refresh")}
            </Button>
          </div>
          <p className={css.count} data-testid="team-teams-count">
            {t("panel.team.teams.count", { n: teams.length })}
          </p>
          {teams.length === 0 ? (
            <EmptyState
              title={t("panel.team.teams.empty")}
              description={t("panel.team.teams.emptyHint")}
              testId="team-teams-empty"
            />
          ) : (
            <ul
              className={css.list}
              aria-label={t("panel.team.teams.listLabel")}
              data-testid="team-list"
            >
              {teams.map((team) => {
                const active = draft !== null && !isNew && draft.id === team.id;
                return (
                  <li key={team.id}>
                    <button
                      type="button"
                      className={css.listItem}
                      data-active={active ? "true" : "false"}
                      data-testid={`team-list-item-${team.id}`}
                      onClick={() => handleSelect(team.id)}
                    >
                      <span className={css.listItemTitle}>{team.name}</span>
                      <span className={css.listItemSub}>
                        {t("panel.team.teams.rowMeta", {
                          members: team.members.length,
                          preset: team.rootPreset,
                        })}
                      </span>
                      <span className={css.listItemSub}>
                        {team.rootSessionId !== null
                          ? t("panel.team.runtime.rootSessionLabel", {
                              sessionId: team.rootSessionId,
                            })
                          : t("panel.team.teams.rootSessionNone")}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {legacyCount > 0 && (
            <p className={css.hint} data-testid="team-legacy-count">
              {t("panel.team.teams.legacyCount", { n: legacyCount })}
            </p>
          )}
        </aside>

        <section className={css.main} data-testid="team-editor-region">
          {draft === null ? (
            <EmptyState
              title={t("panel.team.teams.empty")}
              description={t("panel.team.teams.emptyHint")}
              testId="team-editor-empty"
              action={
                <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={handleNew}>
                  {t("panel.team.teams.new")}
                </Button>
              }
            />
          ) : (
            <form
              className={css.editor}
              data-testid="team-editor"
              onSubmit={(e) => {
                e.preventDefault();
                handleSave();
              }}
            >
              <div className={css.editorHead}>
                <h3 className={css.cardTitle}>
                  {isNew ? t("panel.team.teams.newTitle") : t("panel.team.teams.editTitle")}
                </h3>
                {dirty && (
                  <span className={css.tag} data-testid="team-dirty">
                    {t("panel.team.teams.dirty")}
                  </span>
                )}
              </div>

              {formErrors.length > 0 && (
                <p className={css.formError} role="alert" data-testid="team-form-errors">
                  {t("panel.team.teams.validation", {
                    errors: formErrors.map((k) => t(k)).join("；"),
                  })}
                </p>
              )}
              {actionError !== null && (
                <ErrorNotice
                  error={actionError}
                  t={t}
                  navigate={navigate}
                  testId="team-save-error"
                />
              )}
              {notice !== null && (
                <div
                  className={css.notice}
                  data-kind="ok"
                  role="status"
                  data-testid="team-save-notice"
                >
                  <strong className={css.noticeTitle}>{notice}</strong>
                </div>
              )}

              <div className={css.formGrid}>
                <label className={css.field}>
                  <span className={css.label}>{t("panel.team.teams.id")}</span>
                  <Input
                    data-testid="team-id-input"
                    value={draft.id}
                    disabled={!isNew}
                    onChange={(e) => updateDraft({ id: e.target.value.trim() })}
                  />
                  <span className={css.hint}>{t("panel.team.teams.idHint")}</span>
                </label>
                <label className={css.field}>
                  <span className={css.label}>{t("panel.team.teams.name")}</span>
                  <Input
                    data-testid="team-name-input"
                    placeholder={t("panel.team.teams.namePlaceholder")}
                    value={draft.name}
                    onChange={(e) => updateDraft({ name: e.target.value })}
                  />
                </label>
                <label className={`${css.field} ${css.fieldWide}`}>
                  <span className={css.label}>{t("panel.team.teams.description")}</span>
                  <Input
                    data-testid="team-description-input"
                    placeholder={t("panel.team.teams.descriptionPlaceholder")}
                    value={draft.description}
                    onChange={(e) => updateDraft({ description: e.target.value })}
                  />
                </label>
                <label className={css.field}>
                  <span className={css.label}>{t("panel.team.teams.rootPreset")}</span>
                  <select
                    className={css.select}
                    data-testid="team-root-preset"
                    value={draft.rootPreset}
                    onChange={(e) => updateDraft({ rootPreset: e.target.value })}
                  >
                    {presetChoices.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name !== null && p.name !== "" ? `${p.name} (${p.id})` : p.id}
                      </option>
                    ))}
                  </select>
                </label>
                <div className={css.field}>
                  <span className={css.label}>{t("panel.team.teams.rootSession")}</span>
                  {sessionsFailed ? (
                    <Input
                      data-testid="team-root-session-manual"
                      placeholder="session id"
                      value={draft.rootSessionId ?? ""}
                      onChange={(e) =>
                        updateDraft({
                          rootSessionId:
                            e.target.value.trim() === "" ? null : e.target.value.trim(),
                        })
                      }
                    />
                  ) : (
                    <select
                      className={css.select}
                      data-testid="team-root-session"
                      aria-label={t("panel.team.teams.sessionsLabel")}
                      value={rootSessionValue}
                      onChange={(e) =>
                        updateDraft({
                          rootSessionId: e.target.value === "" ? null : e.target.value,
                        })
                      }
                    >
                      <option value="">{t("panel.team.teams.rootSessionNone")}</option>
                      {rootSessionOptions.map((s) => (
                        <option key={s.sessionId} value={s.sessionId}>
                          {s.sessionId}
                          {s.title !== null && s.title !== ""
                            ? ` · ${s.title}`
                            : s.agentPreset !== null
                              ? ` · ${s.agentPreset}`
                              : ""}
                        </option>
                      ))}
                    </select>
                  )}
                  <span className={css.hint}>
                    {sessionsFailed
                      ? t("panel.team.teams.rootSessionUnavailable")
                      : t("panel.team.teams.rootSessionHint")}
                  </span>
                </div>
              </div>

              <section className={css.card}>
                <h4 className={css.sectionTitle}>{t("panel.team.teams.budget")}</h4>
                <BudgetFields
                  idPrefix="team-budget"
                  budget={draft.budget}
                  onChange={(next) => updateDraft({ budget: next })}
                  t={t}
                />
                {effective !== null && (
                  <p className={css.hint} data-testid="team-effective-budget">
                    {t("panel.team.teams.effectiveBudget")}：
                    {t("panel.team.teams.effectiveBudgetValue", {
                      tokens: logic.formatBudgetValue(effective.total.maxTokens),
                      turns: logic.formatBudgetValue(effective.total.maxTurns),
                      cost:
                        effective.total.maxCostUsd === null
                          ? "—"
                          : String(effective.total.maxCostUsd),
                    })}
                  </p>
                )}
              </section>

              <label className={css.field}>
                <span className={css.label}>{t("panel.team.teams.launchTemplate")}</span>
                <textarea
                  className={css.textarea}
                  data-testid="team-launch-template"
                  rows={4}
                  placeholder={t("panel.team.launch.defaultTemplate")}
                  value={draft.launchTemplate}
                  onChange={(e) => updateDraft({ launchTemplate: e.target.value })}
                />
                <span className={css.hint}>{t("panel.team.teams.launchTemplateHint")}</span>
              </label>

              <section className={css.card} data-testid="team-members">
                <div className={css.toolbar}>
                  <h4 className={css.sectionTitle}>
                    {t("panel.team.teams.members")} · {draft.members.length}
                  </h4>
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<Plus size={14} />}
                    data-testid="team-add-member"
                    onClick={addMember}
                  >
                    {t("panel.team.teams.addMember")}
                  </Button>
                </div>
                {draft.members.length === 0 ? (
                  <EmptyState
                    title={t("panel.team.teams.membersEmpty")}
                    description={t("panel.team.teams.membersEmptyHint")}
                    testId="team-members-empty"
                  />
                ) : (
                  <ul className={css.memberList}>
                    {draft.members.map((member, index) => {
                      const memberPresets = withCurrentPreset(options, member.preset);
                      return (
                        <li
                          key={`${member.id}-${index}`}
                          className={css.memberCard}
                          data-testid={`team-member-${index}`}
                        >
                          <div className={css.memberHead}>
                            <strong className={css.rowTitle}>
                              {t("panel.team.teams.memberTitle", { n: index + 1 })}
                            </strong>
                            {member.name !== "" && (
                              <span className={css.rowSub}>{member.name}</span>
                            )}
                            {!member.enabled && (
                              <span
                                className={css.tag}
                                data-testid={`team-member-disabled-${index}`}
                              >
                                {t("panel.team.teams.memberBadgeDisabled")}
                              </span>
                            )}
                            <div className={css.rowActions}>
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={docIndex === index ? <EyeOff size={14} /> : <Eye size={14} />}
                                data-testid={`team-member-preset-view-${index}`}
                                onClick={() => togglePresetDoc(index, member.preset)}
                              >
                                {docIndex === index
                                  ? t("panel.team.teams.hidePreset")
                                  : t("panel.team.teams.viewPreset")}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={<Trash2 size={14} />}
                                data-testid={`team-member-remove-${index}`}
                                onClick={() => removeMember(index)}
                              >
                                {t("panel.team.teams.removeMember")}
                              </Button>
                            </div>
                          </div>
                          <div className={css.formGrid}>
                            <label className={css.field}>
                              <span className={css.label}>{t("panel.team.teams.memberId")}</span>
                              <Input
                                data-testid={`team-member-id-${index}`}
                                value={member.id}
                                onChange={(e) => updateMember(index, { id: e.target.value.trim() })}
                              />
                            </label>
                            <label className={css.field}>
                              <span className={css.label}>{t("panel.team.teams.memberName")}</span>
                              <Input
                                data-testid={`team-member-name-${index}`}
                                placeholder={t("panel.team.teams.memberNamePlaceholder")}
                                value={member.name}
                                onChange={(e) => updateMember(index, { name: e.target.value })}
                              />
                            </label>
                            <label className={css.field}>
                              <span className={css.label}>
                                {t("panel.team.teams.memberPreset")}
                              </span>
                              <select
                                className={css.select}
                                data-testid={`team-member-preset-${index}`}
                                value={member.preset}
                                onChange={(e) => updateMember(index, { preset: e.target.value })}
                              >
                                {memberPresets.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name !== null && p.name !== ""
                                      ? `${p.name} (${p.id})`
                                      : p.id}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className={css.field}>
                              <span className={css.label}>{t("panel.team.teams.memberRole")}</span>
                              <Input
                                data-testid={`team-member-role-${index}`}
                                placeholder={t("panel.team.teams.memberRolePlaceholder")}
                                value={member.role}
                                onChange={(e) => updateMember(index, { role: e.target.value })}
                              />
                            </label>
                            <label className={`${css.field} ${css.fieldWide}`}>
                              <span className={css.label}>
                                {t("panel.team.teams.memberPrompt")}
                              </span>
                              <textarea
                                className={css.textarea}
                                data-testid={`team-member-prompt-${index}`}
                                rows={2}
                                placeholder={t("panel.team.teams.memberPromptPlaceholder")}
                                value={member.prompt}
                                onChange={(e) => updateMember(index, { prompt: e.target.value })}
                              />
                            </label>
                            <label className={css.field}>
                              <span className={css.label}>
                                {t("panel.team.teams.memberSkills")}
                              </span>
                              <Input
                                data-testid={`team-member-skills-${index}`}
                                value={logic.joinList(member.skills)}
                                onChange={(e) =>
                                  updateMember(index, { skills: logic.splitList(e.target.value) })
                                }
                              />
                            </label>
                            <label className={css.field}>
                              <span className={css.label}>{t("panel.team.teams.memberTools")}</span>
                              <Input
                                data-testid={`team-member-tools-${index}`}
                                value={logic.joinList(member.tools)}
                                onChange={(e) =>
                                  updateMember(index, { tools: logic.splitList(e.target.value) })
                                }
                              />
                            </label>
                            <div className={css.field}>
                              <Checkbox
                                checked={member.enabled}
                                label={t("panel.team.teams.memberEnabled")}
                                onChange={(next) => updateMember(index, { enabled: next })}
                              />
                            </div>
                          </div>
                          <div className={css.card}>
                            <span className={css.label}>{t("panel.team.teams.memberBudget")}</span>
                            <BudgetFields
                              idPrefix={`team-member-${index}`}
                              budget={member.budget}
                              onChange={(next) => updateMember(index, { budget: next })}
                              t={t}
                            />
                          </div>
                          {docIndex === index && (
                            <div className={css.presetDoc} data-testid="team-preset-doc">
                              <span className={css.label}>
                                {t("panel.team.teams.presetDocTitle", { preset: member.preset })}
                              </span>
                              {presetDocError !== null ? (
                                <p
                                  className={css.formError}
                                  role="alert"
                                  data-testid="team-preset-doc-error"
                                >
                                  {t("panel.team.teams.presetDocFailed", {
                                    message: presetDocError,
                                  })}
                                </p>
                              ) : presetDoc !== null ? (
                                <pre className={css.pre} data-testid="team-preset-doc-content">
                                  {presetDoc.content}
                                </pre>
                              ) : (
                                <LoadingState label={t("panel.team.loading")} />
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <div className={css.formActions}>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Save size={14} />}
                  type="submit"
                  disabled={busy}
                  data-testid="team-save"
                >
                  {t("panel.team.save")}
                </Button>
                {dirty && (
                  <Button variant="ghost" size="sm" data-testid="team-reset" onClick={handleReset}>
                    {t("panel.team.teams.reset")}
                  </Button>
                )}
                {!isNew && (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="team-open-runtime"
                    onClick={() => props.onOpenRuntime(draft.id)}
                  >
                    {t("panel.team.teams.open")}
                  </Button>
                )}
                {!isNew && !confirmDelete && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Trash2 size={14} />}
                    data-testid="team-delete"
                    onClick={() => setConfirmDelete(true)}
                  >
                    {t("panel.team.delete")}
                  </Button>
                )}
                {!isNew && confirmDelete && (
                  <span className={css.confirm} data-testid="team-delete-confirm-box">
                    <span className={css.formError}>
                      {t("panel.team.teams.deleteConfirm", { name: draft.name || draft.id })}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      data-testid="team-delete-confirm"
                      onClick={handleDelete}
                    >
                      {t("panel.team.delete")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      data-testid="team-delete-cancel"
                      onClick={() => setConfirmDelete(false)}
                    >
                      {t("panel.team.cancel")}
                    </Button>
                  </span>
                )}
              </div>
              <p className={css.hint}>{t("panel.team.teams.startHint")}</p>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
