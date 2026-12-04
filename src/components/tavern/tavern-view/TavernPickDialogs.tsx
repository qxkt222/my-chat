import { convertFileSrc } from "@tauri-apps/api/core";
import { UsersRound, Users, BookOpen } from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useT } from "@/lib/i18n";
import type { CharacterCard, TavernConversation } from "@/types";

export interface TavernPickDialogsProps {
  showGroupPicker: boolean;
  setShowGroupPicker: (value: boolean) => void;
  cards: CharacterCard[];
  groupSel: string[];
  setGroupSel: (updater: (prev: string[]) => string[]) => void;
  tavern: ReturnType<typeof useTavernStore.getState>;
  showLorePicker: boolean;
  setShowLorePicker: (value: boolean) => void;
  active: TavernConversation | undefined;
  charStore: ReturnType<typeof useCharacterStore.getState>;
}

/** 群聊角色选择弹层 + 会话级世界书选择弹层。 */
export function TavernPickDialogs({
  showGroupPicker,
  setShowGroupPicker,
  cards,
  groupSel,
  setGroupSel,
  tavern,
  showLorePicker,
  setShowLorePicker,
  active,
  charStore,
}: TavernPickDialogsProps) {
  const t = useT();

  return (
    <>
      {/* 群聊角色选择弹层 */}
      {showGroupPicker && (
        <div
          className="fixed inset-0 z-[90] bg-black/40 flex items-center justify-center"
          onClick={() => setShowGroupPicker(false)}
        >
          <div
            className="w-[380px] max-w-[90vw] bg-card border border-border rounded-lg shadow-xl p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5 mb-3">
              <UsersRound className="w-4 h-4 text-primary" />
              <span className="text-sm font-semibold">{t("tavern.groupNew")}</span>
              <span className="text-[10px] text-muted-foreground">{t("tavern.groupHint")}</span>
            </div>
            <div className="space-y-1 max-h-[40vh] overflow-y-auto">
              {cards.map((c) => {
                const on = groupSel.includes(c.id);
                return (
                  <label
                    key={c.id}
                    className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-xs select-none"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() =>
                        setGroupSel((p) => (on ? p.filter((x) => x !== c.id) : [...p, c.id]))
                      }
                      className="accent-[#1A6FB5]"
                    />
                    <span
                      className={`w-5 h-5 rounded-full overflow-hidden bg-muted shrink-0 flex items-center justify-center`}
                    >
                      {c.avatarPath ? (
                        <img
                          src={convertFileSrc(c.avatarPath)}
                          alt={c.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Users className="w-2.5 h-2.5 text-muted-foreground" />
                      )}
                    </span>
                    <span className={on ? "text-primary font-medium" : "text-muted-foreground"}>
                      {c.name}
                    </span>
                  </label>
                );
              })}
              {cards.length === 0 && (
                <p className="text-xs text-muted-foreground py-3 text-center">
                  {t("tavern.noChars")}
                </p>
              )}
            </div>
            <div className="flex justify-end mt-3">
              <button
                onClick={() => {
                  if (groupSel.length >= 2) {
                    void tavern.createGroupChat(groupSel).then(() => setShowGroupPicker(false));
                  }
                }}
                className="px-3 py-1.5 text-xs rounded bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
                disabled={groupSel.length < 2}
                title={groupSel.length < 2 ? t("tavern.groupNeed2") : ""}
              >
                {t("tavern.groupCreate")}（{groupSel.length}）
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 会话级世界书选择弹层(聊天级绑定,酒馆 Chat Lore) */}
      {showLorePicker && active && (
        <div
          className="fixed inset-0 z-[90] bg-black/40 flex items-center justify-center"
          onClick={() => setShowLorePicker(false)}
        >
          <div
            className="w-[380px] max-w-[90vw] bg-card border border-border rounded-lg shadow-xl p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5 mb-3">
              <BookOpen className="w-4 h-4 text-primary" />
              <span className="text-sm font-semibold">{t("tavern.lorebooks")}</span>
              <span className="text-[10px] text-muted-foreground">{t("tavern.lorebooksHint")}</span>
            </div>
            {Object.keys(charStore.lorebooks).length === 0 ? (
              <p className="text-xs text-muted-foreground py-3 text-center">{t("lore.noBooks")}</p>
            ) : (
              <div className="space-y-1">
                {Object.entries(charStore.lorebooks).map(([id, b]) => {
                  const on = active.lorebookIds?.includes(id) ?? false;
                  return (
                    <label
                      key={id}
                      className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-xs select-none"
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => {
                          const cur = active.lorebookIds || [];
                          const next = on ? cur.filter((x) => x !== id) : [...cur, id];
                          tavern.setLorebooks(active.id, next);
                        }}
                        className="accent-[#1A6FB5]"
                      />
                      <span className={on ? "text-primary font-medium" : "text-muted-foreground"}>
                        {b.name || id}
                      </span>
                      <span className="text-[10px] text-muted-foreground ml-auto">
                        {b.entries.length} 条
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <div className="flex justify-end mt-3">
              <button
                onClick={() => setShowLorePicker(false)}
                className="px-3 py-1.5 text-xs rounded bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {t("settings.save")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
