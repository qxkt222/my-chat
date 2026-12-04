import type { MutableRefObject } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { detectEmotion, emotionImagePath } from "@/lib/emotion";
import { MessageBubble } from "@/components/chat/MessageBubble";
import type { CharacterCard, Message, Persona, TavernConversation } from "@/types";

export interface TavernMessageListProps {
  active: TavernConversation;
  activeCard: CharacterCard | null | undefined;
  activePersona: Persona | null;
  charStore: ReturnType<typeof useCharacterStore.getState>;
  tavern: ReturnType<typeof useTavernStore.getState>;
  lastAssistantIdx: number;
  brokenEmo: Set<string>;
  virtuosoRef: MutableRefObject<VirtuosoHandle | null>;
  msgRefs: MutableRefObject<Record<string, HTMLElement | null>>;
  avatarOf: (path?: string) => string | null;
  editMessage: (msg: Message) => Promise<void>;
}

/** 消息区:虚拟化(只渲染可见行)+ followOutput 流式自动滚动。 */
export function TavernMessageList({
  active,
  activeCard,
  activePersona,
  charStore,
  tavern,
  lastAssistantIdx,
  brokenEmo,
  virtuosoRef,
  msgRefs,
  avatarOf,
  editMessage,
}: TavernMessageListProps) {
  return (
    <div className="flex-1 min-h-0">
      <Virtuoso
        key={active.id}
        ref={virtuosoRef}
        data={active.messages}
        computeItemKey={(_, m) => m.id}
        initialTopMostItemIndex={{
          index: Math.max(0, active.messages.length - 1),
          align: "end",
        }}
        followOutput={(isAtBottom) => (isAtBottom ? "auto" : false)}
        increaseViewportBy={200}
        itemContent={(mi, m) => {
          // 群聊:按消息角色名解析头像/显示名;单角色:会话级
          const isGroup = (active.groupCharIds?.length || 0) >= 2;
          const charCard = isGroup
            ? charStore.characters.find((c) => c.name === m.model)
            : activeCard;
          const charName = isGroup
            ? charCard?.name || m.model || active.character_name
            : active.character_name;
          // 重新生成(酒馆语义):仅最后一条 assistant 支持重放——此前硬编码
          // 工作模式 useChatStore.regenerate 导致酒馆点它静默失效。
          // 下标在渲染前算好(O(n)),这里只做整数比较。
          const isLastAssistant = m.role === "assistant" && mi === lastAssistantIdx;
          // 表情图片:assistant 完成回复按情绪关键词命中切换(未命中回退角色头像);
          // 表情图文件不存在(未上传)时同样回退角色头像,避免破图
          let charAvatar = avatarOf(charCard?.avatarPath);
          if (
            m.role === "assistant" &&
            charCard &&
            !m.content.includes("▍") &&
            !brokenEmo.has(m.id)
          ) {
            const emo = detectEmotion(m.content, charCard);
            const emoPath = emo ? emotionImagePath(charCard, emo) : null;
            if (emoPath) charAvatar = avatarOf(emoPath);
          }
          return (
            <div className="max-w-3xl mx-auto px-4 py-1.5">
              <div
                ref={(el) => {
                  msgRefs.current[m.id] = el;
                }}
                className="transition-colors rounded"
              >
                <MessageBubble
                  message={m}
                  rpCharName={charName}
                  rpCharAvatar={charAvatar}
                  rpUserName={activePersona?.name}
                  rpUserAvatar={avatarOf(activePersona?.avatarPath)}
                  onTranslate={(msg) => tavern.translateMessage(active.id, msg.id)}
                  translating={tavern.translatingIds.includes(m.id)}
                  onSwipe={(msg, dir) => tavern.swipe(msg.id, dir)}
                  onRetry={isLastAssistant ? (msg) => void tavern.swipeGenerate(msg.id) : undefined}
                  onContinue={
                    isLastAssistant ? (msg) => void tavern.continueMessage(msg.id) : undefined
                  }
                  onEdit={editMessage}
                />
              </div>
            </div>
          );
        }}
        components={{
          Footer: () =>
            tavern.isStreaming ? (
              <div className="max-w-3xl mx-auto px-4 py-2 flex items-center gap-1 text-muted-foreground text-sm">
                <span className="animate-pulse-dot w-1.5 h-1.5 bg-primary rounded-full" />
                <span
                  className="animate-pulse-dot w-1.5 h-1.5 bg-primary rounded-full"
                  style={{ animationDelay: "0.2s" }}
                />
                <span
                  className="animate-pulse-dot w-1.5 h-1.5 bg-primary rounded-full"
                  style={{ animationDelay: "0.4s" }}
                />
              </div>
            ) : null,
        }}
      />
    </div>
  );
}
