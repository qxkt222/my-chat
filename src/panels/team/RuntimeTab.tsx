// panels/team/RuntimeTab.tsx — 「运行台」页签：启动/停用团队模式、成员树、任务板、消息轨迹、预算/用量。
//
// 落点（docs §4 + vendored DSH typert 实测）：
//   · 启动：session/create（无根会话时新建）→ teams/putAgentTeam 记住 rootSessionId →
//          agentTeams/setEnabled({agentId, enabled:true}) → session/prompt 发送启动指令（模板渲染）。
//   · 投影：teams/getTaskboard({rootSessionId}) → {available, reason, enabled, tasks, members, budget, …}
//           （members = subagents.listDescendants；tasks = agentTeams.listTasks；永不抛错，冷会话给 reason）。
//   · 实时：session/state（根/成员 running + inbox 队列）；每 5 秒自动刷新任务板（可手动刷新）。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Play, RefreshCw, Square } from "lucide-react";
import { Button, Input, Tag } from "@/ui/primitives";
import { EmptyState } from "@/ui/kit";
import type { KernelClient } from "@/kernel/types";
import type { PanelNavigate } from "../types";
import * as api from "./api";
import * as logic from "./logic";
import { ErrorNotice } from "./ErrorNotice";
import { MemberTree } from "./MemberTree";
import { TaskBoard } from "./TaskBoard";
import { TrajectoryPanel } from "./TrajectoryPanel";
import { UsagePanel } from "./UsagePanel";
import type { TeamT } from "./i18n";
import type { AgentTeam, SessionAddress, SessionState, Taskboard } from "./types";
import css from "./team.module.css";

export interface RuntimeTabProps {
  kernel: KernelClient;
  t: TeamT;
  navigate: PanelNavigate;
  team: AgentTeam | null;
  onTeamSaved: (team: AgentTeam) => void;
}

type Notice = { kind: "ok" | "error"; text: string; error?: unknown };

const BOARD_POLL_MS = 5000;

export function RuntimeTab({ kernel, t, navigate, team, onTeamSaved }: RuntimeTabProps): ReactNode {
  const rootSessionId = team?.rootSessionId ?? null;
  const [boardNonce, setBoardNonce] = useState(0);
  // 任务板快照按 rootSessionId 归属：切换团队后旧快照自动失效（派生，不在 effect 里同步清空）。
  const [boardState, setBoardState] = useState<{
    rootId: string | null;
    board: Taskboard | null;
    status: "ready" | "error";
    error: unknown;
  }>({ rootId: null, board: null, status: "ready", error: null });
  const [rootStateVal, setRootStateVal] = useState<{ rootId: string; state: SessionState } | null>(
    null
  );
  const [goal, setGoal] = useState("");
  const [launchBusy, setLaunchBusy] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [launchNotice, setLaunchNotice] = useState<Notice | null>(null);
  const [selected, setSelected] = useState<{ rootId: string | null; id: string | null }>({
    rootId: null,
    id: null,
  });

  // 任务板 + 根会话状态：每次 rootSessionId / nonce 变化重拉（回调里才 setState）。
  useEffect(() => {
    if (rootSessionId === null) return;
    let stale = false;
    api.getTaskboard(kernel, rootSessionId).then(
      (res) => {
        if (stale) return;
        setBoardState({ rootId: rootSessionId, board: res, status: "ready", error: null });
      },
      (err: unknown) => {
        if (stale) return;
        setBoardState({ rootId: rootSessionId, board: null, status: "error", error: err });
      }
    );
    api.readSessionState(kernel, rootSessionId).then(
      (s) => {
        if (!stale) setRootStateVal({ rootId: rootSessionId, state: s });
      },
      () => undefined
    );
    return () => {
      stale = true;
    };
  }, [kernel, rootSessionId, boardNonce]);

  // 轻量轮询：成员树 activity / 任务板状态随根代理推进自动刷新。
  useEffect(() => {
    if (rootSessionId === null) return;
    const timer = window.setInterval(() => setBoardNonce((n) => n + 1), BOARD_POLL_MS);
    return () => window.clearInterval(timer);
  }, [rootSessionId]);

  const board =
    rootSessionId !== null && boardState.rootId === rootSessionId ? boardState.board : null;
  const boardStatus: "idle" | "loading" | "ready" | "error" =
    rootSessionId === null
      ? "idle"
      : boardState.rootId !== rootSessionId
        ? "loading"
        : boardState.status;
  const boardError =
    rootSessionId !== null && boardState.rootId === rootSessionId ? boardState.error : null;
  const rootState =
    rootSessionId !== null && rootStateVal !== null && rootStateVal.rootId === rootSessionId
      ? rootStateVal.state
      : null;

  const nodes = useMemo(
    () =>
      logic.buildMemberTree(
        rootSessionId,
        board?.members ?? [],
        rootState === null ? null : rootState.running
      ),
    [rootSessionId, board, rootState]
  );

  // 选中的成员：默认根；选中的成员不在树里（消失 / 换了根会话）时回落到根。
  const selectedMemberId =
    rootSessionId === null
      ? null
      : selected.rootId === rootSessionId &&
          selected.id !== null &&
          nodes.some((n) => n.id === selected.id)
        ? selected.id
        : rootSessionId;
  const setSelectedMemberId = (id: string): void => {
    setSelected({ rootId: rootSessionId, id });
  };

  // 地址按内容稳定（任务板刷新导致 nodes 换引用时不重建 trajectories 的订阅）。
  const addressKey = useMemo(() => {
    if (rootSessionId === null || selectedMemberId === null) return null;
    return JSON.stringify(logic.addressForMember(rootSessionId, selectedMemberId, nodes));
  }, [rootSessionId, selectedMemberId, nodes]);
  const address = useMemo<SessionAddress | null>(
    () => (addressKey === null ? null : (JSON.parse(addressKey) as SessionAddress)),
    [addressKey]
  );

  const sessionIds = useMemo(() => {
    const ids: string[] = [];
    if (rootSessionId !== null) ids.push(rootSessionId);
    for (const n of nodes) if (n.kind === "child") ids.push(n.id);
    return ids;
  }, [rootSessionId, nodes]);

  const budget = useMemo(
    () => board?.budget ?? (team !== null ? logic.effectiveBudget(team) : null),
    [board, team]
  );

  const launchText = useMemo(() => {
    if (team === null) return "";
    const template =
      team.launchTemplate.trim() !== ""
        ? team.launchTemplate
        : t("panel.team.launch.defaultTemplate");
    return logic.renderLaunchTemplate(template, {
      teamName: team.name,
      members: logic.formatMemberList(team.members),
      goal: goal.trim() !== "" ? goal.trim() : t("panel.team.none"),
    });
  }, [team, goal, t]);

  const handleLaunch = (): void => {
    if (team === null || launchBusy) return;
    setLaunchBusy(true);
    setLaunchNotice(null);
    const run = async (): Promise<void> => {
      let rootId = team.rootSessionId;
      let created = false;
      if (rootId === null || rootId === "") {
        const session = await api.createSession(kernel, { agentPreset: team.rootPreset });
        if (session.sessionId === "") {
          throw Object.assign(new Error("session/create returned no sessionId"), {
            code: "session/create-failed",
          });
        }
        rootId = session.sessionId;
        created = true;
        const saved = await api.putAgentTeam(kernel, { ...team, rootSessionId: rootId });
        onTeamSaved(saved);
      }
      await api.setTeamEnabled(kernel, rootId, true);
      const accepted = await api.promptSession(
        kernel,
        logic.sessionPromptPayload(rootId, launchText, api.mintRequestId("team-launch"))
      );
      if (!accepted) {
        throw Object.assign(new Error("prompt not accepted"), { code: "session/not-accepted" });
      }
      const okText = created
        ? `${t("panel.team.runtime.sessionCreated", { sessionId: rootId })} · ${t("panel.team.runtime.launchSent")}`
        : t("panel.team.runtime.launchSent");
      setLaunchNotice({ kind: "ok", text: okText });
      setBoardNonce((n) => n + 1);
    };
    run().then(
      () => setLaunchBusy(false),
      (err: unknown) => {
        setLaunchBusy(false);
        setLaunchNotice({ kind: "error", text: logic.errorMessageOf(err), error: err });
      }
    );
  };

  const handleStop = (): void => {
    if (rootSessionId === null || stopBusy) return;
    setStopBusy(true);
    setLaunchNotice(null);
    api.setTeamEnabled(kernel, rootSessionId, false).then(
      () => {
        setStopBusy(false);
        setLaunchNotice({ kind: "ok", text: t("panel.team.runtime.stopDone") });
        setBoardNonce((n) => n + 1);
      },
      (err: unknown) => {
        setStopBusy(false);
        setLaunchNotice({ kind: "error", text: logic.errorMessageOf(err), error: err });
      }
    );
  };

  const sendInstruction = useCallback(
    async (instruction: string): Promise<{ ok: boolean; error?: unknown }> => {
      if (rootSessionId === null) {
        return {
          ok: false,
          error: Object.assign(new Error("no root session"), { code: "team/no-root" }),
        };
      }
      try {
        const accepted = await api.promptSession(
          kernel,
          logic.sessionPromptPayload(rootSessionId, instruction, api.mintRequestId("team-task"))
        );
        if (!accepted) {
          return {
            ok: false,
            error: Object.assign(new Error("prompt not accepted"), {
              code: "session/not-accepted",
            }),
          };
        }
        return { ok: true };
      } catch (err: unknown) {
        return { ok: false, error: err };
      }
    },
    [kernel, rootSessionId]
  );

  if (team === null) {
    return (
      <div className={css.body} data-testid="team-runtime-tab">
        <EmptyState
          title={t("panel.team.runtime.pickTeam")}
          description={t("panel.team.teams.startHint")}
          testId="team-runtime-pick-team"
        />
      </div>
    );
  }

  const canSend = rootSessionId !== null && board !== null && board.available && board.enabled;
  const reasonKey = board !== null ? logic.taskboardReasonKey(board.reason) : null;
  const selectedIsRoot = selectedMemberId !== null && selectedMemberId === rootSessionId;

  return (
    <div className={css.body} data-testid="team-runtime-tab">
      <div className={css.card} data-testid="team-runtime-header">
        <div className={css.toolbar}>
          <h3 className={css.cardTitle}>{team.name}</h3>
          <code className={css.code}>{t("panel.team.runtime.configPath", { team: team.id })}</code>
          {rootSessionId !== null && (
            <code className={css.code} data-testid="team-root-session-label">
              {t("panel.team.runtime.rootSessionLabel", { sessionId: rootSessionId })}
            </code>
          )}
          {board !== null && (
            <Tag tone={board.enabled ? "success" : "neutral"}>
              <span
                data-testid="team-enabled-state"
                data-enabled={board.enabled ? "true" : "false"}
              >
                {board.enabled ? t("panel.team.runtime.enabled") : t("panel.team.runtime.disabled")}
              </span>
            </Tag>
          )}
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={14} />}
            data-testid="team-runtime-refresh"
            onClick={() => setBoardNonce((n) => n + 1)}
          >
            {t("panel.team.refresh")}
          </Button>
        </div>

        {rootSessionId === null && (
          <p className={css.hint} data-testid="team-runtime-no-root">
            {t("panel.team.runtime.noRoot")} — {t("panel.team.runtime.noRootHint")}
          </p>
        )}

        <label className={css.field}>
          <span className={css.label}>{t("panel.team.runtime.goal")}</span>
          <Input
            data-testid="team-launch-goal"
            placeholder={t("panel.team.runtime.goalPlaceholder")}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>
        <details className={css.launchPreview} data-testid="team-launch-preview">
          <summary className={css.label}>{t("panel.team.runtime.launchPreview")}</summary>
          <pre className={css.pre} data-testid="team-launch-preview-text">
            {launchText}
          </pre>
        </details>
        <div className={css.formActions}>
          <Button
            variant="primary"
            size="sm"
            icon={<Play size={14} />}
            disabled={launchBusy}
            data-testid="team-launch"
            onClick={handleLaunch}
          >
            {launchBusy ? t("panel.team.runtime.launching") : t("panel.team.runtime.launch")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            icon={<Square size={14} />}
            disabled={stopBusy || rootSessionId === null || board?.enabled !== true}
            data-testid="team-stop"
            onClick={handleStop}
          >
            {t("panel.team.runtime.stop")}
          </Button>
        </div>
        {launchNotice !== null &&
          (launchNotice.kind === "error" ? (
            <ErrorNotice
              error={launchNotice.error ?? new Error(launchNotice.text)}
              t={t}
              navigate={navigate}
              testId="team-launch-error"
            />
          ) : (
            <div
              className={css.notice}
              data-kind="ok"
              role="status"
              data-testid="team-launch-notice"
            >
              <strong className={css.noticeTitle}>{launchNotice.text}</strong>
            </div>
          ))}
      </div>

      {boardStatus === "error" && (
        <ErrorNotice
          error={boardError}
          t={t}
          navigate={navigate}
          onRetry={() => setBoardNonce((n) => n + 1)}
          testId="team-board-error"
        />
      )}
      {board !== null && !board.available && boardStatus === "ready" && (
        <div
          className={css.notice}
          data-kind="info"
          role="status"
          data-testid="team-board-unavailable"
        >
          <div className={css.noticeMain}>
            <strong className={css.noticeTitle}>{t("panel.team.runtime.boardUnavailable")}</strong>
            <span className={css.noticeText}>
              {reasonKey !== null
                ? t(reasonKey)
                : board.reason !== null
                  ? t("panel.team.runtime.reason.other", { reason: board.reason })
                  : ""}
            </span>
          </div>
        </div>
      )}

      <div className={css.runtimeGrid}>
        <MemberTree
          t={t}
          nodes={nodes}
          selectedId={selectedMemberId}
          onSelect={(id) => setSelectedMemberId(id)}
        />
        <TaskBoard
          t={t}
          navigate={navigate}
          board={board}
          canSend={canSend}
          busy={boardStatus === "loading"}
          onSend={sendInstruction}
        />
      </div>

      {address !== null && selectedMemberId !== null && (
        <TrajectoryPanel
          key={`${selectedMemberId}:${JSON.stringify(address)}`}
          kernel={kernel}
          t={t}
          navigate={navigate}
          memberId={selectedMemberId}
          address={address}
          isRoot={selectedIsRoot}
        />
      )}

      <UsagePanel kernel={kernel} t={t} budget={budget} sessionIds={sessionIds} />
    </div>
  );
}
