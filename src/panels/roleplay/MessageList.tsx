// panels/roleplay/MessageList.tsx — 酒馆消息列表：消息气泡 + swipe 变体（切换/新建/删除）+ 译文 + 思考折叠。
// 消息正文来自 DSH session 事件（logic.deriveHistory）；变体/译文覆盖写回酒馆会话记录 messageMeta（父组件负责）。
import { useState, type ReactNode } from "react";
import type { CharacterCard, Persona } from "@/types";
import {
  displayContent,
  isGroupConversation,
  nextVariantIndex,
  resolveGroupSpeaker,
  swipeVariantCount,
} from "./logic";
import type { RoleplayT, RpMessageView, TavernConversation } from "./types";
import css from "./roleplay.module.css";

export interface MessageListProps {
  t: RoleplayT;
  conv: TavernConversation;
  messages: readonly RpMessageView[];
  cards: readonly CharacterCard[];
  activePersona: Persona | null;
  showTranslation: boolean;
  generating: boolean;
  greeting: string | null;
  onSwipe: (msg: RpMessageView, dir: -1 | 1) => void;
  onAddVariant: (msg: RpMessageView, text: string) => void;
  onDeleteVariant: (msg: RpMessageView) => void;
}

function initialOf(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") return "?";
  return Array.from(trimmed)[0] ?? "?";
}

interface ResolvedMessage {
  name: string;
  text: string;
}

export function MessageList(props: MessageListProps): ReactNode {
  const { t, conv, messages, cards, activePersona, showTranslation, generating, greeting } = props;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const isGroup = isGroupConversation(conv);
  const singleCard = cards.find((c) => c.id === conv.character_id) ?? null;
  const singleName =
    singleCard?.name !== undefined && singleCard.name !== ""
      ? singleCard.name
      : conv.character_name !== ""
        ? conv.character_name
        : conv.character_id;
  const userName =
    activePersona !== null && activePersona.name !== ""
      ? activePersona.name
      : t("panel.roleplay.you");

  const resolve = (msg: RpMessageView): ResolvedMessage => {
    if (msg.role === "user") return { name: userName, text: displayContent(msg) };
    if (isGroup) {
      const speaker = resolveGroupSpeaker(msg, conv, cards);
      return { name: speaker.name ?? t("panel.roleplay.unknownSpeaker"), text: speaker.text };
    }
    return {
      name: singleName !== "" ? singleName : t("panel.roleplay.unknownSpeaker"),
      text: displayContent(msg),
    };
  };

  const startAdd = (msg: RpMessageView): void => {
    setEditingId(msg.id);
    setDraft(displayContent(msg));
  };
  const cancelAdd = (): void => {
    setEditingId(null);
    setDraft("");
  };
  const saveAdd = (msg: RpMessageView): void => {
    if (draft.trim() === "") return;
    props.onAddVariant(msg, draft);
    cancelAdd();
  };

  return (
    <ol
      className={css.messages}
      data-testid="rp-messages"
      aria-label={t("panel.roleplay.messagesLabel")}
    >
      {messages.length === 0 && greeting !== null && (
        <li className={`${css.message} ${css.messageAssistant}`} data-testid="rp-greeting">
          <div className={css.avatar} aria-hidden="true">
            {initialOf(isGroup ? conv.character_name : singleName)}
          </div>
          <div className={css.bubble}>
            <div className={css.messageHead}>
              <span className={css.speaker}>{isGroup ? conv.character_name : singleName}</span>
              <span className={css.greetingTag}>{t("panel.roleplay.greeting.tag")}</span>
            </div>
            <div className={css.content}>{greeting}</div>
          </div>
        </li>
      )}
      {messages.map((msg) => {
        const resolved = resolve(msg);
        const variantCount = swipeVariantCount(msg);
        const canPrev = nextVariantIndex(msg, -1) !== null;
        const canNext = nextVariantIndex(msg, 1) !== null;
        const canDelete = msg.variants !== null && msg.variants.length >= 2;
        const editing = editingId === msg.id;
        return (
          <li
            key={msg.id}
            className={`${css.message} ${msg.role === "user" ? css.messageUser : css.messageAssistant}`}
            data-testid={`rp-message-${msg.id}`}
            data-role={msg.role}
          >
            <div className={css.avatar} aria-hidden="true">
              {initialOf(resolved.name)}
            </div>
            <div className={css.bubble}>
              <div className={css.messageHead}>
                <span className={css.speaker} data-testid={`rp-speaker-${msg.id}`}>
                  {resolved.name}
                </span>
                {msg.role === "assistant" && (
                  <div className={css.swipeBar} data-testid={`rp-swipe-${msg.id}`}>
                    <button
                      type="button"
                      className={css.iconButton}
                      data-testid={`rp-swipe-prev-${msg.id}`}
                      aria-label={t("panel.roleplay.swipe.prev")}
                      title={t("panel.roleplay.swipe.prev")}
                      disabled={!canPrev}
                      onClick={() => props.onSwipe(msg, -1)}
                    >
                      ◀
                    </button>
                    <span className={css.variantIndex} data-testid={`rp-variant-index-${msg.id}`}>
                      {msg.variantIndex + 1}/{variantCount}
                    </span>
                    <button
                      type="button"
                      className={css.iconButton}
                      data-testid={`rp-swipe-next-${msg.id}`}
                      aria-label={t("panel.roleplay.swipe.next")}
                      title={t("panel.roleplay.swipe.next")}
                      disabled={!canNext}
                      onClick={() => props.onSwipe(msg, 1)}
                    >
                      ▶
                    </button>
                    <button
                      type="button"
                      className={css.textButton}
                      data-testid={`rp-variant-add-${msg.id}`}
                      onClick={() => startAdd(msg)}
                    >
                      {t("panel.roleplay.swipe.add")}
                    </button>
                    <button
                      type="button"
                      className={css.textButton}
                      data-testid={`rp-variant-delete-${msg.id}`}
                      disabled={!canDelete}
                      onClick={() => props.onDeleteVariant(msg)}
                    >
                      {t("panel.roleplay.swipe.delete")}
                    </button>
                  </div>
                )}
              </div>

              {msg.reasoning !== null && msg.reasoning !== "" && (
                <details className={css.reasoning} data-testid={`rp-reasoning-${msg.id}`}>
                  <summary className={css.reasoningSummary}>
                    {t("panel.roleplay.reasoning")}
                  </summary>
                  <div className={css.reasoningBody}>{msg.reasoning}</div>
                </details>
              )}

              <div className={css.content} data-testid={`rp-content-${msg.id}`}>
                {resolved.text}
              </div>

              {showTranslation && msg.translation !== null && msg.translation !== "" && (
                <div className={css.translation} data-testid={`rp-translation-${msg.id}`}>
                  <span className={css.translationLabel}>
                    {t("panel.roleplay.translation.label")}
                  </span>
                  <div>{msg.translation}</div>
                </div>
              )}

              {msg.error !== null && msg.error !== "" && (
                <div
                  className={css.messageError}
                  role="alert"
                  data-testid={`rp-message-error-${msg.id}`}
                >
                  {msg.error}
                </div>
              )}

              {msg.role === "assistant" && editing && (
                <div className={css.variantEditor} data-testid={`rp-variant-editor-${msg.id}`}>
                  <textarea
                    className={css.variantInput}
                    data-testid={`rp-variant-input-${msg.id}`}
                    aria-label={t("panel.roleplay.swipe.addInputLabel")}
                    rows={3}
                    value={draft}
                    onChange={(event) => setDraft(event.currentTarget.value)}
                  />
                  <div className={css.variantActions}>
                    <button
                      type="button"
                      className={css.primaryButton}
                      data-testid={`rp-variant-save-${msg.id}`}
                      disabled={draft.trim() === ""}
                      onClick={() => saveAdd(msg)}
                    >
                      {t("panel.roleplay.save")}
                    </button>
                    <button
                      type="button"
                      className={css.textButton}
                      data-testid={`rp-variant-cancel-${msg.id}`}
                      onClick={cancelAdd}
                    >
                      {t("panel.roleplay.cancel")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </li>
        );
      })}
      {generating && (
        <li className={css.typing} data-testid="rp-typing" role="status">
          <span className={css.typingDot} aria-hidden="true" />
          {t("panel.roleplay.typing")}
        </li>
      )}
    </ol>
  );
}
