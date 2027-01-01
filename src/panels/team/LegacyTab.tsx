// panels/team/LegacyTab.tsx — 「旧团队」页签：迁移来的 v0.5.0 团队（mychat_teams.teams / messages 表，只读）。
// 数据面：teams/listLegacyTeams、teams/getLegacyTeam(teamId)、teams/listLegacyMessages(teamId)。
import { useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { EmptyState, ErrorState, LoadingState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import * as logic from "./logic";
import type { TeamT } from "./i18n";
import type { LegacyMessage, LegacyTeam } from "./types";
import css from "./team.module.css";

export interface LegacyTabProps {
  kernel: KernelClient;
  t: TeamT;
}

function roleLabel(role: string, t: TeamT): string {
  if (role === "manager") return t("panel.team.legacy.role.manager");
  if (role === "worker") return t("panel.team.legacy.role.worker");
  if (role === "user") return t("panel.team.legacy.role.user");
  return role;
}

export function LegacyTab({ kernel, t }: LegacyTabProps): ReactNode {
  const [nonce, setNonce] = useState(0);
  const [listStatus, setListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [listError, setListError] = useState<unknown>(null);
  const [teams, setTeams] = useState<LegacyTeam[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailStatus, setDetailStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [detailError, setDetailError] = useState<unknown>(null);
  const [detail, setDetail] = useState<LegacyTeam | null>(null);
  const [messages, setMessages] = useState<LegacyMessage[]>([]);

  /** 重拉旧团队列表并清空详情（事件处理器里 reset，effect 体内不直接 setState）。 */
  const refresh = (): void => {
    setListStatus("loading");
    setListError(null);
    setSelectedId(null);
    setDetailStatus("idle");
    setDetail(null);
    setMessages([]);
    setNonce((n) => n + 1);
  };

  useEffect(() => {
    let stale = false;
    api.listLegacyTeams(kernel).then(
      (rows) => {
        if (stale) return;
        setTeams(rows);
        setListStatus("ready");
      },
      (err: unknown) => {
        if (stale) return;
        setListError(err);
        setListStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, nonce]);

  const select = (teamId: string): void => {
    setSelectedId(teamId);
    setDetailStatus("loading");
    setDetailError(null);
    setDetail(null);
    setMessages([]);
    Promise.all([api.getLegacyTeam(kernel, teamId), api.listLegacyMessages(kernel, teamId)]).then(
      ([team, msgs]) => {
        setDetail(team);
        setMessages(msgs);
        setDetailStatus("ready");
      },
      (err: unknown) => {
        setDetailError(err);
        setDetailStatus("error");
      }
    );
  };

  return (
    <div className={css.body} data-testid="team-legacy-tab">
      <div className={css.toolbar}>
        <div className={css.noticeMain}>
          <h3 className={css.cardTitle}>{t("panel.team.legacy.title")}</h3>
          <span className={css.hint}>{t("panel.team.legacy.hint")}</span>
        </div>
        <Tag tone="outline">{t("panel.team.legacy.readOnly")}</Tag>
        <Button
          variant="ghost"
          size="sm"
          icon={<RefreshCw size={14} />}
          data-testid="team-legacy-refresh"
          onClick={refresh}
        >
          {t("panel.team.refresh")}
        </Button>
      </div>

      {listStatus === "loading" && (
        <LoadingState label={t("panel.team.loading")} testId="team-legacy-loading" />
      )}
      {listStatus === "error" && (
        <ErrorState
          title={t("panel.team.legacy.loadFailed")}
          message={logic.errorMessageOf(listError)}
          {...(logic.extractErrorCode(listError) !== ""
            ? { code: logic.extractErrorCode(listError) }
            : {})}
          testId="team-legacy-error"
          actions={
            <Button variant="outline" size="sm" data-testid="team-legacy-retry" onClick={refresh}>
              {t("panel.team.retry")}
            </Button>
          }
        />
      )}
      {listStatus === "ready" && teams.length === 0 && (
        <EmptyState
          title={t("panel.team.legacy.empty")}
          description={t("panel.team.legacy.emptyHint")}
          testId="team-legacy-empty"
        />
      )}
      {listStatus === "ready" && teams.length > 0 && (
        <div className={css.split}>
          <aside className={css.sidebar}>
            <ul
              className={css.list}
              aria-label={t("panel.team.legacy.listLabel")}
              data-testid="team-legacy-list"
            >
              {teams.map((team) => (
                <li key={team.id}>
                  <button
                    type="button"
                    className={css.listItem}
                    data-active={selectedId === team.id ? "true" : "false"}
                    data-testid={`team-legacy-item-${team.id}`}
                    onClick={() => select(team.id)}
                  >
                    <span className={css.listItemTitle}>{team.name}</span>
                    <span className={css.listItemSub}>
                      {team.id} · {t("panel.team.legacy.workers")} {team.workers.length}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <section className={css.main} data-testid="team-legacy-detail-region">
            {detailStatus === "idle" && (
              <p className={css.hint} data-testid="team-legacy-select-hint">
                {t("panel.team.legacy.selectHint")}
              </p>
            )}
            {detailStatus === "loading" && (
              <LoadingState label={t("panel.team.loading")} testId="team-legacy-detail-loading" />
            )}
            {detailStatus === "error" && (
              <ErrorState
                title={t("panel.team.legacy.loadFailed")}
                message={logic.errorMessageOf(detailError)}
                {...(logic.extractErrorCode(detailError) !== ""
                  ? { code: logic.extractErrorCode(detailError) }
                  : {})}
                testId="team-legacy-detail-error"
              />
            )}
            {detailStatus === "ready" && detail !== null && (
              <div className={css.detailStack} data-testid="team-legacy-detail">
                <div className={css.editorHead}>
                  <h4 className={css.cardTitle}>{detail.name}</h4>
                  <code className={css.code}>{detail.id}</code>
                  <Tag tone="outline">{t("panel.team.legacy.readOnly")}</Tag>
                </div>
                {detail.description !== "" && <p className={css.taskDesc}>{detail.description}</p>}
                <div className={css.metrics}>
                  {detail.createdAt !== "" && (
                    <span className={css.metric}>
                      {t("panel.team.legacy.createdAt")}：{detail.createdAt}
                    </span>
                  )}
                  {detail.updatedAt !== "" && (
                    <span className={css.metric}>
                      {t("panel.team.legacy.updatedAt")}：{detail.updatedAt}
                    </span>
                  )}
                </div>

                <section className={css.card} data-testid="team-legacy-manager">
                  <h5 className={css.sectionTitle}>{t("panel.team.legacy.manager")}</h5>
                  <div className={css.metrics}>
                    <span className={css.metric}>
                      {t("panel.team.legacy.model")}：{detail.manager.model || t("panel.team.none")}
                    </span>
                    <span className={css.metric}>
                      {t("panel.team.legacy.temperature")}：
                      {detail.manager.temperature === null
                        ? t("panel.team.none")
                        : String(detail.manager.temperature)}
                    </span>
                  </div>
                  {detail.manager.systemPrompt !== "" && (
                    <>
                      <span className={css.label}>{t("panel.team.legacy.systemPrompt")}</span>
                      <pre className={css.pre}>{detail.manager.systemPrompt}</pre>
                    </>
                  )}
                </section>

                <section className={css.card} data-testid="team-legacy-workers">
                  <h5 className={css.sectionTitle}>
                    {t("panel.team.legacy.workers")} · {detail.workers.length}
                  </h5>
                  {detail.workers.length === 0 ? (
                    <p className={css.hint}>{t("panel.team.legacy.workersEmpty")}</p>
                  ) : (
                    <ul className={css.memberList}>
                      {detail.workers.map((worker) => {
                        const budgetText = logic.legacyBudgetText(worker);
                        return (
                          <li
                            key={worker.id}
                            className={css.memberCard}
                            data-testid={`team-legacy-worker-${worker.id}`}
                          >
                            <div className={css.memberHead}>
                              <strong className={css.rowTitle}>{worker.name}</strong>
                              <span className={css.rowSub}>{worker.id}</span>
                              <Tag tone={worker.enabled ? "success" : "neutral"}>
                                {worker.enabled
                                  ? t("panel.team.legacy.enabled")
                                  : t("panel.team.legacy.disabled")}
                              </Tag>
                              <Tag tone="outline">
                                {worker.persistent
                                  ? t("panel.team.legacy.persistent")
                                  : t("panel.team.legacy.temporary")}
                              </Tag>
                            </div>
                            {worker.description !== "" && (
                              <p className={css.taskDesc}>{worker.description}</p>
                            )}
                            <div className={css.metrics}>
                              <span className={css.metric}>
                                {t("panel.team.legacy.model")}：
                                {worker.model || t("panel.team.none")}
                              </span>
                              {budgetText !== "" && (
                                <span className={css.metric}>
                                  {t("panel.team.legacy.budget")}：{budgetText}
                                </span>
                              )}
                            </div>
                            {worker.skills.length > 0 && (
                              <div className={css.rowTitleLine}>
                                <span className={css.label}>{t("panel.team.legacy.skills")}</span>
                                {worker.skills.map((s) => (
                                  <Tag key={s} tone="outline">
                                    {s}
                                  </Tag>
                                ))}
                              </div>
                            )}
                            {worker.mcpTools.length > 0 && (
                              <div className={css.rowTitleLine}>
                                <span className={css.label}>{t("panel.team.legacy.mcpTools")}</span>
                                {worker.mcpTools.map((s) => (
                                  <Tag key={s} tone="outline">
                                    {s}
                                  </Tag>
                                ))}
                              </div>
                            )}
                            {worker.systemPrompt !== "" && (
                              <>
                                <span className={css.label}>
                                  {t("panel.team.legacy.systemPrompt")}
                                </span>
                                <pre className={css.pre}>{worker.systemPrompt}</pre>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className={css.card} data-testid="team-legacy-messages">
                  <h5 className={css.sectionTitle}>
                    {t("panel.team.legacy.messages")} · {messages.length}
                  </h5>
                  {messages.length === 0 ? (
                    <p className={css.hint}>{t("panel.team.legacy.messagesEmpty")}</p>
                  ) : (
                    <ol className={css.trajectoryList}>
                      {messages.map((m) => (
                        <li
                          key={`${m.teamId}-${m.seq}`}
                          className={css.trajectoryRow}
                          data-testid="team-legacy-message"
                        >
                          <div className={css.rowTitleLine}>
                            <Tag tone="outline">{roleLabel(m.role, t)}</Tag>
                            <span className={css.rowSub}>
                              {t("panel.team.trajectory.seq", { seq: m.seq })}
                            </span>
                            {m.createdAt !== "" && (
                              <span className={css.rowSub}>{m.createdAt}</span>
                            )}
                          </div>
                          <pre className={css.trajectoryText}>{m.content}</pre>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
