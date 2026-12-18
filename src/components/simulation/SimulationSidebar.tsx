import { FlaskConical, PanelLeftClose, Plus, Search, Settings2, Trash2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import type { SimType, SimulationConversation } from "@/types";
import { SIM_TYPE_LABEL } from "./presets";

export interface SimulationSidebarProps {
  conversations: SimulationConversation[];
  byType: Record<SimType, SimulationConversation[]>;
  activeId: string | null;
  search: string;
  onSearchChange: (value: string) => void;
  onNew: () => void;
  onOpenSettings: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  /** 折叠成窄条（240px → 40px） */
  onCollapse: () => void;
}

/** 左栏:推演会话列表(按类型分组)。 */
export function SimulationSidebar({
  conversations,
  byType,
  activeId,
  search,
  onSearchChange,
  onNew,
  onOpenSettings,
  onSelect,
  onDelete,
  onCollapse,
}: SimulationSidebarProps) {
  const t = useT();

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-surface">
      <div className="flex items-center gap-1.5 px-3 pt-2.5 pb-1.5">
        <FlaskConical className="w-4 h-4 text-blue-500" />
        <span className="text-sm font-semibold">{t("sim.title")}</span>
        <div className="flex-1" />
        <button
          onClick={onOpenSettings}
          title={t("sim.manage")}
          className="p-1 rounded hover:bg-surface-2 text-ink-mute"
        >
          <Settings2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onCollapse}
          title="收起推演侧栏"
          aria-label="收起推演侧栏"
          className="p-1 rounded hover:bg-surface-2 text-ink-mute"
        >
          <PanelLeftClose className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 新建推演 */}
      <div className="px-2 pb-1.5">
        <button
          onClick={onNew}
          className="w-full px-2 py-1.5 text-[11px] rounded bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 justify-center"
        >
          <Plus className="w-3.5 h-3.5" /> {t("sim.new")}
        </button>
      </div>

      {/* 会话搜索 */}
      <div className="px-2 pb-1.5">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t("sim.search")}
            className="w-full pl-7 pr-2 py-1.5 text-xs bg-muted border border-border rounded focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      </div>

      {/* 会话列表(按类型分组) */}
      <div className="flex-1 overflow-y-auto px-1 pb-2">
        {conversations.length === 0 && (
          <p className="text-[11px] text-muted-foreground px-3 py-4 text-center">
            {t("sim.emptyChats")}
          </p>
        )}
        {(["story", "sandbox", "tactical"] as SimType[]).map((type) => {
          const convs = byType[type];
          if (convs.length === 0) return null;
          return (
            <div key={type} className="mb-1">
              <div className="text-[10px] text-muted-foreground px-2 py-0.5 flex items-center gap-1">
                <span
                  className={`px-1 py-px rounded text-[9px] ${
                    type === "story"
                      ? "bg-primary/10 text-primary"
                      : type === "sandbox"
                        ? "bg-success-bg text-success"
                        : "bg-warning-bg text-warning"
                  }`}
                >
                  {SIM_TYPE_LABEL[type]}
                </span>
              </div>
              {convs.map((c) => (
                <div
                  key={c.id}
                  onClick={() => onSelect(c.id)}
                  className={`group flex items-center gap-1.5 px-2 py-1.5 rounded text-xs cursor-pointer transition-colors ${activeId === c.id ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"}`}
                  title={c.setup || c.title}
                >
                  <span className="flex-1 truncate">{c.title}</span>
                  {c.timeLabel && (
                    <span className="text-[9px] text-muted-foreground shrink-0">{c.timeLabel}</span>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void (async () => {
                        if (await askConfirm(t("sim.deleteConfirm"))) void onDelete(c.id);
                      })();
                    }}
                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-destructive/20 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
