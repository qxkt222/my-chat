// panels/team/index.tsx — 代理团队面板（W8-D 真实实现；替换 W3-C 占位）。
//
// 概念（W1-B §2.10 / 03 §3.6 #3）：DSH 的 Team = subagent 树（spawn / fork）+ 共享任务板，
// 不是多人群聊。面板三页签：
//   · 团队   — AgentTeam 配置（teams ns）：成员↔preset 映射（prompt/model/skills/tools 组合在 preset）、
//              每成员与团队预算、启动指令模板；新建 / 编辑 / 删除；只读查看 preset 定义（agentPresets/read）。
//   · 运行台 — 启动（agentTeams/setEnabled + session/prompt 启动指令）、成员树（实时状态）、任务板
//              （getTaskboard 投影；动作经 session/prompt 下发给根代理的 team_task_* 工具）、成员消息轨迹
//              （session/events + session/observeEvent + session/state inbox）、预算/用量（tokenMeter）。
//   · 旧团队 — 迁移来的 v0.5.0 团队与消息（mychat_teams.teams/messages 只读，listLegacyTeams 等）。
//
// 契约见 src/panels/types.ts（PanelModule / PanelProps）；消息分片 src/lib/i18n/v6/team.ts。
// 注意：内核未就绪时只显示占位（订阅 kernel.subscribeStatus，就绪后自动加载），不崩。
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { SegmentedTabs, type SegmentedTab } from "@/ui/primitives";
import type { KernelClient, KernelConnState } from "@/kernel/types";
import type { PanelProps } from "../types";
import * as api from "./api";
import { createTeamT } from "./i18n";
import { ErrorNotice } from "./ErrorNotice";
import { TeamsTab } from "./TeamsTab";
import { RuntimeTab } from "./RuntimeTab";
import { LegacyTab } from "./LegacyTab";
import type { AgentTeam, PresetRow } from "./types";
import css from "./team.module.css";

export type TeamTab = "teams" | "runtime" | "legacy";

const VALID_TABS: readonly TeamTab[] = ["teams", "runtime", "legacy"];

export function tabFromParams(params: URLSearchParams): TeamTab {
  const raw = params.get("tab");
  if (raw === "runtime" || raw === "legacy" || raw === "teams") return raw;
  return "teams";
}

/** 订阅内核连接态（connecting → ready 后页面自动进入真实 UI）。 */
function useKernelState(kernel: KernelClient): KernelConnState {
  return useSyncExternalStore(
    (onChange) => kernel.subscribeStatus(() => onChange()),
    () => kernel.status().state,
    () => kernel.status().state
  );
}

interface TeamsData {
  status: "loading" | "ready" | "error";
  teams: AgentTeam[];
  presets: PresetRow[];
  error: unknown;
  reload: () => void;
  upsert: (team: AgentTeam) => void;
  remove: (id: string) => void;
}

/** 团队列表 + preset 名册（teams/listAgentTeams + teams/listPresets）。 */
function useTeamsData(kernel: KernelClient, enabled: boolean): TeamsData {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [teams, setTeams] = useState<AgentTeam[]>([]);
  const [presets, setPresets] = useState<PresetRow[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    Promise.all([api.listAgentTeams(kernel), api.listTeamPresets(kernel)]).then(
      ([teamRows, presetRows]) => {
        if (stale) return;
        setTeams(teamRows);
        setPresets(presetRows);
        setError(null);
        setStatus("ready");
      },
      (err: unknown) => {
        if (stale) return;
        setError(err);
        setStatus("error");
      }
    );
    return () => {
      stale = true;
    };
  }, [kernel, enabled, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const upsert = useCallback((team: AgentTeam) => {
    setTeams((prev) => {
      const index = prev.findIndex((x) => x.id === team.id);
      if (index < 0) return [...prev, team].sort((a, b) => a.id.localeCompare(b.id));
      const next = [...prev];
      next[index] = team;
      return next;
    });
  }, []);
  const remove = useCallback((id: string) => {
    setTeams((prev) => prev.filter((x) => x.id !== id));
  }, []);

  return { status, teams, presets, error, reload, upsert, remove };
}

export default function TeamPanel(props: PanelProps): ReactNode {
  const { kernel, i18n, navigate, params } = props;
  const t = useMemo(() => createTeamT(i18n), [i18n]);
  const kernelState = useKernelState(kernel);
  const [tab, setTab] = useState<TeamTab>(() => tabFromParams(params));
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(() => params.get("team"));

  const data = useTeamsData(kernel, kernelState === "ready");
  const selectedTeam = useMemo(
    () => data.teams.find((x) => x.id === selectedTeamId) ?? null,
    [data.teams, selectedTeamId]
  );

  const onChangeTab = (next: TeamTab): void => {
    if (!VALID_TABS.includes(next)) return;
    setTab(next);
  };

  const openRuntime = (teamId: string): void => {
    setSelectedTeamId(teamId);
    setTab("runtime");
  };

  const items: [SegmentedTab<TeamTab>, ...SegmentedTab<TeamTab>[]] = [
    {
      value: "teams",
      label: t("panel.team.tab.teams"),
      id: "team-tab-teams",
      panelId: "team-panel-teams",
    },
    {
      value: "runtime",
      label: t("panel.team.tab.runtime"),
      id: "team-tab-runtime",
      panelId: "team-panel-runtime",
    },
    {
      value: "legacy",
      label: t("panel.team.tab.legacy"),
      id: "team-tab-legacy",
      panelId: "team-panel-legacy",
    },
  ];

  const header = (
    <header className={css.header}>
      <h2 className={css.title}>{t("panel.team.title")}</h2>
      <p className={css.subtitle}>{t("panel.team.subtitle")}</p>
    </header>
  );

  if (kernelState !== "ready") {
    return (
      <div className={css.panel} data-panel="team" data-testid="panel-team">
        {header}
        <div
          className={css.notice}
          data-kind="info"
          role="status"
          data-testid="team-kernel-not-ready"
          data-state={kernelState}
        >
          <div className={css.noticeMain}>
            <strong className={css.noticeTitle}>{t("panel.team.kernel.notReady")}</strong>
            <span className={css.noticeText}>{t("panel.team.kernel.notReadyHint")}</span>
            <span className={css.hint}>{t("panel.team.kernel.state", { state: kernelState })}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={css.panel} data-panel="team" data-testid="panel-team">
      {header}
      <SegmentedTabs
        className={css.tabs}
        items={items}
        value={tab}
        onChange={onChangeTab}
        label={t("panel.team.tabsLabel")}
        size="sm"
      />
      <div
        id={`team-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`team-tab-${tab}`}
        className={css.panelBody}
      >
        {tab === "legacy" ? (
          <LegacyTab kernel={kernel} t={t} />
        ) : data.status === "error" && data.teams.length === 0 ? (
          <ErrorNotice
            error={data.error}
            t={t}
            navigate={navigate}
            onRetry={data.reload}
            testId="team-data-error"
          />
        ) : tab === "teams" ? (
          <TeamsTab
            kernel={kernel}
            t={t}
            navigate={navigate}
            teams={data.teams}
            presets={data.presets}
            status={data.status}
            error={data.error}
            reload={data.reload}
            selectedId={selectedTeamId}
            onSelect={setSelectedTeamId}
            onTeamSaved={data.upsert}
            onTeamDeleted={data.remove}
            onOpenRuntime={openRuntime}
          />
        ) : (
          <RuntimeTab
            kernel={kernel}
            t={t}
            navigate={navigate}
            team={selectedTeam}
            onTeamSaved={data.upsert}
          />
        )}
      </div>
    </div>
  );
}

export { TeamPanel };
