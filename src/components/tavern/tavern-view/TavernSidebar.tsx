import { convertFileSrc } from "@tauri-apps/api/core";
import { Users, Search, Trash2, Plus, Settings2, UserRound, UsersRound } from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useT } from "@/lib/i18n";
import type { CharacterCard, TavernConversation } from "@/types";

export interface TavernSidebarProps {
  charStore: ReturnType<typeof useCharacterStore.getState>;
  tavern: ReturnType<typeof useTavernStore.getState>;
  cards: CharacterCard[];
  search: string;
  setSearch: (value: string) => void;
  convSearch: string;
  setConvSearch: (value: string) => void;
  convsByChar: Record<string, TavernConversation[]>;
  onOpenSettings: () => void;
  onStartCharacter: (charId: string) => void;
  onNewGroup: () => void;
}

/** 左栏:角色卡 + Persona + RP 会话(按角色分组)。 */
export function TavernSidebar({
  charStore,
  tavern,
  cards,
  search,
  setSearch,
  convSearch,
  setConvSearch,
  convsByChar,
  onOpenSettings,
  onStartCharacter,
  onNewGroup,
}: TavernSidebarProps) {
  const t = useT();

  return (
    <aside className="w-60 bg-card border-r border-border flex flex-col shrink-0">
      {/* 标题 + 管理入口 */}
      <div className="flex items-center gap-1.5 px-3 pt-2.5 pb-1.5">
        <Users className="w-4 h-4 text-primary" />
        <span className="text-sm font-semibold">{t("tavern.title")}</span>
        <div className="flex-1" />
        <button
          onClick={onOpenSettings}
          title={t("tavern.manage")}
          className="p-1 rounded hover:bg-muted text-muted-foreground"
        >
          <Settings2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 角色卡搜索 */}
      <div className="px-2 pb-1.5">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("tavern.searchChar")}
            className="w-full pl-7 pr-2 py-1.5 text-xs bg-muted border border-border rounded focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
        {/* 群聊入口:多选角色建群聊 */}
        <button
          onClick={onNewGroup}
          className="w-full mt-1.5 px-2 py-1.5 text-[11px] rounded border border-dashed border-primary/40 text-primary hover:bg-primary/5 flex items-center gap-1.5"
        >
          <UsersRound className="w-3.5 h-3.5" /> {t("tavern.groupNew")}
        </button>
      </div>

      {/* 角色卡列表 */}
      <div className="text-[10px] text-[#8899A6] uppercase tracking-[0.6px] px-3.5 pb-1">
        {t("tavern.characters")}
      </div>
      <div className="overflow-y-auto px-1 max-h-44">
        {cards.map((c) => (
          <button
            key={c.id}
            onClick={() => onStartCharacter(c.id)}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded text-xs hover:bg-muted transition-colors text-left"
            title={t("tavern.start", { name: c.name })}
          >
            <span className="w-6 h-6 rounded-full overflow-hidden bg-muted shrink-0 flex items-center justify-center">
              {c.avatarPath ? (
                <img
                  src={convertFileSrc(c.avatarPath)}
                  alt={c.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Users className="w-3 h-3 text-muted-foreground" />
              )}
            </span>
            <span className="flex-1 truncate">{c.name}</span>
            <Plus className="w-3 h-3 text-muted-foreground opacity-0 group-hover:opacity-100" />
          </button>
        ))}
        {cards.length === 0 && (
          <p className="text-[11px] text-muted-foreground px-3 py-4 text-center">
            {t("tavern.noChars")}
          </p>
        )}
      </div>

      {/* Persona 切换(全局激活;{{user}} 宏 = 此名) */}
      <div className="border-t border-border mt-2 px-3 pt-2 pb-1.5">
        <div className="flex items-center gap-1 text-[10px] text-[#8899A6] uppercase tracking-[0.6px] mb-1">
          <UserRound className="w-3 h-3" /> {t("persona.title")}
        </div>
        <select
          value={charStore.activePersonaId}
          onChange={(e) => charStore.setActivePersona(e.target.value)}
          className="w-full px-2 py-1.5 text-xs bg-background border border-input rounded"
          title={t("persona.activate")}
        >
          <option value="">{t("tavern.noPersona")}</option>
          {charStore.personas.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {/* RP 会话列表(按角色分组;支持搜索标题/角色名) */}
      <div className="px-2 pt-1.5 pb-0.5">
        <div className="relative">
          <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={convSearch}
            onChange={(e) => setConvSearch(e.target.value)}
            placeholder={t("tavern.searchChats")}
            className="w-full pl-6 pr-2 py-1 text-[11px] bg-muted border border-border rounded focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-1 pb-2">
        {tavern.conversations.length === 0 && (
          <p className="text-[11px] text-muted-foreground px-3 py-3 text-center">
            {t("tavern.emptyChats")}
          </p>
        )}
        {Object.entries(convsByChar).map(([charId, convs]) => {
          const isGroup = charId === "__group__";
          const card = isGroup ? null : charStore.characters.find((c) => c.id === charId);
          // 会话搜索:按标题或角色名过滤(群聊按成员名)
          const q = convSearch.trim().toLowerCase();
          const visible = q
            ? convs.filter((c) => {
                if (c.title.toLowerCase().includes(q)) return true;
                const names = (c.groupCharIds || [])
                  .map((id) => charStore.characters.find((x) => x.id === id)?.name || "")
                  .join(" ");
                return names.toLowerCase().includes(q);
              })
            : convs;
          if (visible.length === 0) return null;
          return (
            <div key={charId} className="mb-1">
              <div className="text-[10px] text-muted-foreground px-2 py-0.5">
                {isGroup ? t("tavern.groupSection") : card?.name || "?"}
              </div>
              {visible.map((c) => (
                <div
                  key={c.id}
                  onClick={() => tavern.setActive(c.id)}
                  className={`group flex items-center gap-1.5 px-2 py-1.5 rounded text-xs cursor-pointer transition-colors ${tavern.activeId === c.id ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"}`}
                >
                  <span className="flex-1 truncate">{c.title}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      tavern.removeConv(c.id);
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
