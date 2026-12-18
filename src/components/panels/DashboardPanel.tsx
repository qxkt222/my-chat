// panels/DashboardPanel.tsx — 工作台（docs/ui-redesign.md §2 / §7）
//
// 四块：继续上次 / 最近团队 / 运行中任务 / 快捷新建。
//
// 设计约束：
//   1. 数据只从现有 store 读取，本组件不新增全局状态、不改任何 store；
//   2. 所有跳转统一走 useNavStore().navigate，保证内存状态与地址栏同步；
//   3. 没有「大数字统计卡」——列表行直接给出可继续的对象与下一步动作；
//   4. 空态要能指导下一步，而不是空白。

import { useEffect, useMemo } from "react";
import { Activity, MessageSquare, Settings, Users } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useNavStore } from "@/router/useNavStore";
import { useChatStore } from "@/stores/useChatStore";
import { useConversationStore } from "@/stores/useConversationStore";
import { useSdStore } from "@/stores/useSdStore";
import { useSimulationStore } from "@/stores/useSimulationStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useTeamStore } from "@/stores/useTeamStore";
import { ActivityRow } from "@/components/ui/ActivityRow";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ListRow } from "@/components/ui/ListRow";
import { Panel } from "@/components/ui/Panel";

const RECENT_CHAT_LIMIT = 5;
const RECENT_TEAM_LIMIT = 3;

interface RunningTaskRow {
  id: "stream" | "team" | "draw";
  name: string;
}

/** ISO → 毫秒；坏数据排在最后而不是让 sort 结果变成 NaN。 */
function toMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 时间展示：今天只给 HH:MM，更早的补上 MM-DD。
 * now 可注入，测试里不必依赖真实时钟。
 */
export function formatActivityTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return clock;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock}`;
}

export function DashboardPanel() {
  const t = useT();
  const navigate = useNavStore((s) => s.navigate);

  const conversations = useConversationStore((s) => s.allConversations);
  const archived = useConversationStore((s) => s.archived);

  const teams = useTeamStore((s) => s.teams);
  const teamsLoaded = useTeamStore((s) => s.loaded);
  const teamRunning = useTeamStore((s) => s.running);
  const runningTeamId = useTeamStore((s) => s.runningTeamId);
  const createTeam = useTeamStore((s) => s.createTeam);

  const chatStreaming = useChatStore((s) => s.isStreaming);
  const tavernStreaming = useTavernStore((s) => s.isStreaming);
  const simulationStreaming = useSimulationStore((s) => s.isStreaming);
  const drawStarting = useSdStore((s) => s.starting);

  // 工作台是新壳默认落点，而团队列表通常在进入团队面板时才加载。
  // 首次直接落在工作台时主动拉一次，否则「最近团队」会长期是空态。
  // 失败（IPC 未就绪）按空态处理，不阻塞页面。
  useEffect(() => {
    if (teamsLoaded) return;
    void useTeamStore
      .getState()
      .load()
      .catch(() => {
        // 静默降级：用户仍可从侧栏进入团队面板重试。
      });
  }, [teamsLoaded]);

  const recentChats = useMemo(() => {
    const archivedSet = new Set(archived);
    return [...conversations]
      .filter((c) => !archivedSet.has(c.id))
      .sort((a, b) => toMs(b.updated_at) - toMs(a.updated_at))
      .slice(0, RECENT_CHAT_LIMIT);
  }, [conversations, archived]);

  const recentTeams = useMemo(
    () =>
      [...teams]
        .sort((a, b) => toMs(b.updated_at) - toMs(a.updated_at))
        .slice(0, RECENT_TEAM_LIMIT),
    [teams]
  );

  const runningTasks = useMemo(() => {
    const rows: RunningTaskRow[] = [];
    // 对话 / 角色扮演 / 推演的流式生成在壳层看来是同一件事：模型正在出字。
    if (chatStreaming || tavernStreaming || simulationStreaming) {
      rows.push({ id: "stream", name: t("activity.streaming") });
    }
    if (teamRunning) {
      const name = teams.find((x) => x.id === runningTeamId)?.name;
      rows.push({
        id: "team",
        name: name ? `${t("activity.teamRun")} · ${name}` : t("activity.teamRun"),
      });
    }
    // 绘图任务队列目前是工作区内部状态；store 层能观测到的进行中动作是
    // 内嵌 sd-server 的启动（启动期间不能再次点「生成」）。
    if (drawStarting) {
      rows.push({ id: "draw", name: `${t("draw.title")} · ${t("draw.sdStarting")}` });
    }
    return rows;
  }, [
    chatStreaming,
    tavernStreaming,
    simulationStreaming,
    teamRunning,
    runningTeamId,
    teams,
    drawStarting,
    t,
  ]);

  const startChat = () => {
    // 与 Ctrl+N 一致：先建会话（内部会设为 active 并开标签），再切面板。
    void useConversationStore
      .getState()
      .create()
      .catch(() => {
        // 创建失败也切到对话面板，用户可在那里重试。
      });
    navigate("chat");
  };

  const startTeam = () => {
    void createTeam(t("dashboard.defaultTeamName"))
      .then((team) => navigate("team", { team: team.id }))
      .catch(() => {
        // 建队失败（如 IPC 未就绪）仍打开团队面板，由面板内入口重试。
        navigate("team");
      });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-panel="dashboard">
      <Panel title={t("nav.dashboard")} subtitle={t("dashboard.subtitle")}>
        <div className="grid grid-cols-1 gap-sp-4 lg:grid-cols-2">
          <Card title={t("dashboard.recentChats")} bodyClassName="p-sp-2">
            {recentChats.length === 0 ? (
              <EmptyState
                icon={<MessageSquare className="h-6 w-6" />}
                title={t("dashboard.noChats")}
                description={t("dashboard.noChatsHint")}
                action={
                  <Button size="sm" onClick={startChat}>
                    {t("sidebar.new")}
                  </Button>
                }
              />
            ) : (
              <div className="flex flex-col">
                {recentChats.map((conv) => (
                  <ListRow
                    key={conv.id}
                    leading={<MessageSquare className="h-4 w-4" />}
                    title={conv.title || t("dashboard.untitledChat")}
                    meta={`${formatActivityTime(conv.updated_at)} · ${
                      conv.model_name || t("no.model")
                    }`}
                    onClick={() => navigate("chat", { conv: conv.id })}
                  />
                ))}
              </div>
            )}
          </Card>

          <Card title={t("dashboard.recentTeams")} bodyClassName="p-sp-2">
            {recentTeams.length === 0 ? (
              <EmptyState
                icon={<Users className="h-6 w-6" />}
                title={t("team.noTeams")}
                description={t("team.noTeamsHint")}
                action={
                  <Button size="sm" variant="ghost" onClick={startTeam}>
                    {t("team.newTeam")}
                  </Button>
                }
              />
            ) : (
              <div className="flex flex-col">
                {recentTeams.map((team) => (
                  <ListRow
                    key={team.id}
                    leading={<Users className="h-4 w-4" />}
                    title={team.name}
                    meta={t("dashboard.workers", { n: team.workers.length })}
                    actions={
                      teamRunning && runningTeamId === team.id ? (
                        <Badge tone="blue">{t("team.workerRunning")}</Badge>
                      ) : undefined
                    }
                    onClick={() => navigate("team", { team: team.id })}
                  />
                ))}
              </div>
            )}
          </Card>

          <Card title={t("dashboard.running")} bodyClassName="p-sp-2">
            {runningTasks.length === 0 ? (
              <EmptyState
                icon={<Activity className="h-6 w-6" />}
                title={t("dashboard.noRunning")}
                description={t("dashboard.noRunningHint")}
              />
            ) : (
              <div className="flex flex-col">
                {runningTasks.map((task) => (
                  <ActivityRow key={task.id} status="running" name={task.name} />
                ))}
              </div>
            )}
          </Card>

          <Card title={t("dashboard.quickCreate")}>
            <div className="flex flex-col gap-sp-2">
              <Button
                icon={<MessageSquare className="h-3.5 w-3.5" />}
                className="justify-start"
                onClick={startChat}
              >
                {t("sidebar.new")}
              </Button>
              <Button
                variant="ghost"
                icon={<Users className="h-3.5 w-3.5" />}
                className="justify-start"
                onClick={startTeam}
              >
                {t("team.newTeam")}
              </Button>
              <Button
                variant="ghost"
                icon={<Settings className="h-3.5 w-3.5" />}
                className="justify-start"
                onClick={() => navigate("settings")}
              >
                {t("dashboard.openSettings")}
              </Button>
            </div>
          </Card>
        </div>
      </Panel>
    </div>
  );
}
