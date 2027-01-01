// panels/dashboard/widgets.tsx — 7 个内置工作台 widget 的渲染器（纯展示 + 导航；数据来自 data.ts）。
// 每个 widget 独立处理加载/错误/空态：来源失败只在该卡片显示 ErrorState + 重试，不拖垮整块工作台。
import type { ReactNode } from "react";
import {
  Activity,
  Brush,
  CalendarDays,
  HeartHandshake,
  ListTodo,
  MessageSquare,
  NotebookPen,
  Plus,
  Settings,
  StickyNote,
  Users,
} from "lucide-react";
import { Button, Tag } from "@/ui/primitives";
import { ActivityRow, EmptyState, ErrorState, ListRow } from "@/ui/kit";
import type { PanelNavigate } from "../types";
import type { DashboardData, RunningItem, Source } from "./data";
import {
  QUICK_ACTIONS,
  formatClock,
  pickCompanion,
  pickRecentNotes,
  pickRecentSessions,
  pickRecentTeams,
  scheduleKindKey,
  selectTodaySchedule,
} from "./logic";
import type { DashboardT } from "./i18n";
import css from "./dashboard.module.css";

export interface WidgetContext {
  data: DashboardData;
  t: DashboardT;
  navigate: PanelNavigate;
  refresh: () => void;
  refreshing: boolean;
}

function sourceError(ctx: WidgetContext, testId: string, source: Source<unknown>): ReactNode {
  return (
    <ErrorState
      title={ctx.t("panel.dashboard.widget.error")}
      message={source.error ?? ""}
      testId={testId}
      actions={
        <Button size="sm" variant="outline" onClick={ctx.refresh} disabled={ctx.refreshing}>
          {ctx.t("panel.dashboard.retry")}
        </Button>
      }
    />
  );
}

function kindLabel(t: DashboardT, kind: RunningItem["kind"]): string {
  switch (kind) {
    case "session":
      return t("panel.dashboard.running.session");
    case "job":
      return t("panel.dashboard.running.job");
    case "workflow":
      return t("panel.dashboard.running.workflow");
    default:
      return t("panel.dashboard.running.unknown");
  }
}

function ContinueWidget(ctx: WidgetContext): ReactNode {
  const { data, t, navigate } = ctx;
  const src = data.sessions;
  if (src.status === "error") return sourceError(ctx, "dash-error-continue", src);
  const now = new Date();
  const rows = pickRecentSessions(src.data);
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<MessageSquare size={20} />}
        title={t("panel.dashboard.continue.empty")}
        description={t("panel.dashboard.continue.emptyHint")}
        testId="dash-continue-empty"
        action={
          <Button
            size="sm"
            variant="primary"
            icon={<Plus size={14} />}
            onClick={() => navigate("#/chat")}
            data-testid="dash-continue-start"
          >
            {t("panel.dashboard.continue.start")}
          </Button>
        }
      />
    );
  }
  return (
    <div className={css.rows}>
      {rows.map((s) => {
        const title = s.title ?? t("panel.dashboard.continue.untitled");
        const subtitleParts = [s.agentPreset, formatClock(s.updatedAt, now)].filter(
          (v): v is string => v !== null && v !== ""
        );
        return (
          <ListRow
            key={s.sessionId}
            leading={<MessageSquare size={14} />}
            title={title}
            subtitle={subtitleParts.join(" · ")}
            trailing={
              s.running ? (
                <Tag tone="success">{t("panel.dashboard.continue.running")}</Tag>
              ) : undefined
            }
            onClick={() => navigate(`#/chat?session=${encodeURIComponent(s.sessionId)}`)}
            testId={`dash-session-${s.sessionId}`}
            titleAttr={t("panel.dashboard.continue.open", { title })}
          />
        );
      })}
      <div className={css.widgetFooter}>
        <Button
          size="sm"
          variant="ghost"
          icon={<Plus size={14} />}
          onClick={() => navigate("#/chat")}
          data-testid="dash-continue-new"
        >
          {t("panel.dashboard.continue.start")}
        </Button>
      </div>
    </div>
  );
}

function RecentTeamsWidget(ctx: WidgetContext): ReactNode {
  const { data, t, navigate } = ctx;
  const src = data.teams;
  if (src.status === "error") return sourceError(ctx, "dash-error-teams", src);
  const now = new Date();
  const rows = pickRecentTeams(src.data);
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Users size={20} />}
        title={t("panel.dashboard.teams.empty")}
        description={t("panel.dashboard.teams.emptyHint")}
        testId="dash-teams-empty"
        action={
          <Button
            size="sm"
            variant="primary"
            icon={<Plus size={14} />}
            onClick={() => navigate("#/team")}
            data-testid="dash-teams-create"
          >
            {t("panel.dashboard.teams.create")}
          </Button>
        }
      />
    );
  }
  return (
    <div className={css.rows}>
      {rows.map((team) => (
        <ListRow
          key={team.id}
          leading={<Users size={14} />}
          title={team.name}
          subtitle={`${t("panel.dashboard.teams.members", { n: team.members })} · ${formatClock(
            team.updatedAt,
            now
          )}`}
          onClick={() => navigate(`#/team?team=${encodeURIComponent(team.id)}`)}
          testId={`dash-team-${team.id}`}
          titleAttr={t("panel.dashboard.teams.open", { name: team.name })}
        />
      ))}
    </div>
  );
}

function RunningWidget(ctx: WidgetContext): ReactNode {
  const { data, t } = ctx;
  const src = data.running;
  if (src.status === "error") return sourceError(ctx, "dash-error-running", src);
  const rows = src.data;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Activity size={20} />}
        title={t("panel.dashboard.running.empty")}
        description={t("panel.dashboard.running.emptyHint")}
        testId="dash-running-empty"
      />
    );
  }
  return (
    <div className={css.rows} data-testid="dash-running-list">
      {rows.map((item) => (
        <ActivityRow
          key={item.id}
          active
          label={item.label}
          detail={
            item.detail === ""
              ? kindLabel(t, item.kind)
              : `${kindLabel(t, item.kind)} · ${item.detail}`
          }
        />
      ))}
    </div>
  );
}

const QUICK_ICONS: Record<string, ReactNode> = {
  chat: <MessageSquare size={14} />,
  notes: <NotebookPen size={14} />,
  todo: <ListTodo size={14} />,
  team: <Users size={14} />,
  draw: <Brush size={14} />,
  settings: <Settings size={14} />,
};

function QuickCreateWidget(ctx: WidgetContext): ReactNode {
  const { t, navigate } = ctx;
  return (
    <div className={css.quickGrid}>
      {QUICK_ACTIONS.map((action) => (
        <Button
          key={action.id}
          size="sm"
          variant="outline"
          icon={QUICK_ICONS[action.icon]}
          className={css.quickButton}
          onClick={() => navigate(action.hash)}
          data-testid={`dash-quick-${action.id}`}
        >
          {t(action.labelKey)}
        </Button>
      ))}
    </div>
  );
}

function TodayScheduleWidget(ctx: WidgetContext): ReactNode {
  const { data, t, navigate } = ctx;
  const src = data.schedules;
  if (src.status === "error") return sourceError(ctx, "dash-error-schedule", src);
  const rows = selectTodaySchedule(src.data, new Date());
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<CalendarDays size={20} />}
        title={t("panel.dashboard.schedule.empty")}
        description={t("panel.dashboard.schedule.emptyHint")}
        testId="dash-schedule-empty"
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate("#/todo")}
            data-testid="dash-schedule-open"
          >
            {t("panel.dashboard.schedule.open")}
          </Button>
        }
      />
    );
  }
  return (
    <div className={css.rows}>
      {rows.map((item) => {
        const kindText = t(`panel.dashboard.schedule.kind.${scheduleKindKey(item.kind)}`);
        const when = item.timeLabel === "" ? t("panel.dashboard.schedule.noTime") : item.timeLabel;
        return (
          <ListRow
            key={item.id}
            leading={<CalendarDays size={14} />}
            title={item.title}
            subtitle={`${when} · ${kindText}`}
            onClick={() => navigate("#/todo")}
            testId={`dash-schedule-${item.id}`}
          />
        );
      })}
    </div>
  );
}

function RecentNotesWidget(ctx: WidgetContext): ReactNode {
  const { data, t, navigate } = ctx;
  const src = data.notes;
  if (src.status === "error") return sourceError(ctx, "dash-error-notes", src);
  const now = new Date();
  const rows = pickRecentNotes(src.data);
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<StickyNote size={20} />}
        title={t("panel.dashboard.notes.empty")}
        description={t("panel.dashboard.notes.emptyHint")}
        testId="dash-notes-empty"
        action={
          <Button
            size="sm"
            variant="primary"
            icon={<Plus size={14} />}
            onClick={() => navigate("#/notes")}
            data-testid="dash-notes-create"
          >
            {t("panel.dashboard.notes.create")}
          </Button>
        }
      />
    );
  }
  return (
    <div className={css.rows}>
      {rows.map((note) => {
        const title = note.title !== "" ? note.title : t("panel.dashboard.notes.untitled");
        const subtitle = [note.excerpt, formatClock(note.updatedAt, now)]
          .filter((v) => v !== "")
          .join(" · ");
        return (
          <ListRow
            key={note.id}
            leading={<StickyNote size={14} />}
            title={title}
            subtitle={subtitle}
            trailing={
              note.pinned ? <Tag tone="info">{t("panel.dashboard.notes.pinned")}</Tag> : undefined
            }
            onClick={() => navigate(`#/notes?id=${encodeURIComponent(note.id)}`)}
            testId={`dash-note-${note.id}`}
            titleAttr={t("panel.dashboard.notes.open", { title })}
          />
        );
      })}
    </div>
  );
}

function CompanionGreetingWidget(ctx: WidgetContext): ReactNode {
  const { data, t, navigate } = ctx;
  const src = data.companions;
  if (src.status === "error") return sourceError(ctx, "dash-error-companion", src);
  const companion = pickCompanion(src.data);
  if (companion === null) {
    return (
      <EmptyState
        icon={<HeartHandshake size={20} />}
        title={t("panel.dashboard.companion.empty")}
        description={t("panel.dashboard.companion.emptyHint")}
        testId="dash-companion-empty"
        action={
          <Button
            size="sm"
            variant="primary"
            icon={<HeartHandshake size={14} />}
            onClick={() => navigate("#/companion")}
            data-testid="dash-companion-create"
          >
            {t("panel.dashboard.companion.create")}
          </Button>
        }
      />
    );
  }
  const line = t("panel.dashboard.companion.line", {
    name: companion.name,
    level:
      companion.levelLabel !== ""
        ? companion.levelLabel
        : t("panel.dashboard.companion.unknownLevel"),
    emotion:
      companion.emotionLabel !== ""
        ? companion.emotionLabel
        : t("panel.dashboard.companion.unknownEmotion"),
  });
  return (
    <div className={css.companion} data-testid="dash-companion-card">
      <span className={css.companionAvatar} aria-hidden="true">
        <HeartHandshake size={20} />
      </span>
      <span className={css.companionLine} data-testid="dash-companion-line">
        {line}
      </span>
      <Button
        size="sm"
        variant="primary"
        icon={<MessageSquare size={14} />}
        onClick={() => navigate(`#/companion?id=${encodeURIComponent(companion.id)}`)}
        data-testid="dash-companion-say"
      >
        {t("panel.dashboard.companion.say")}
      </Button>
    </div>
  );
}

/** 内置 widget id → 渲染器。注册表里有 def 但这里没有渲染器的 id 视为插件 widget（通用占位卡）。 */
export const WIDGET_RENDERERS: Readonly<Record<string, (ctx: WidgetContext) => ReactNode>> = {
  continue: ContinueWidget,
  running: RunningWidget,
  "today-schedule": TodayScheduleWidget,
  "recent-notes": RecentNotesWidget,
  "companion-greeting": CompanionGreetingWidget,
  "recent-teams": RecentTeamsWidget,
  "quick-create": QuickCreateWidget,
};
