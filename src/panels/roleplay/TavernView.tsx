// panels/roleplay/TavernView.tsx — 酒馆主视图：角色头（头像/名字/心情）+ 群聊发言者 + 工具条 +
// 摘要折叠 + 消息列表 + 输入区 + 错误横幅。发送/取消/变体由父组件（index.tsx）经 kernel 执行。
import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { CharacterCard, Persona } from "@/types";
import {
  conversationCharacterName,
  conversationMood,
  conversationTitle,
  errorDetailText,
  errorKindKey,
  greetingFor,
  groupMemberCards,
  groupSpeakerId,
  isGroupConversation,
  personaForConversation,
} from "./logic";
import { MessageList } from "./MessageList";
import type {
  ClassifiedError,
  RoleplayT,
  RpMessageView,
  TavernConversation,
  TavernGlobal,
} from "./types";
import css from "./roleplay.module.css";

export interface TavernViewProps {
  t: RoleplayT;
  conv: TavernConversation;
  cards: readonly CharacterCard[];
  personas: readonly Persona[];
  global: TavernGlobal;
  avatarUrl: string | null;
  messages: readonly RpMessageView[];
  historyLoading: boolean;
  historyError: ClassifiedError | null;
  hasMore: boolean;
  loadingEarlier: boolean;
  sending: boolean;
  generating: boolean;
  sendError: ClassifiedError | null;
  showTranslation: boolean;
  input: string;
  onInputChange: (value: string) => void;
  onSend: (text: string) => void;
  onCancel: () => void;
  onSwipe: (msg: RpMessageView, dir: -1 | 1) => void;
  onAddVariant: (msg: RpMessageView, text: string) => void;
  onDeleteVariant: (msg: RpMessageView) => void;
  onSetActiveChar: (cardId: string) => void;
  onToggleAutoRespond: (on: boolean) => void;
  onSetPersona: (personaId: string | null) => void;
  onToggleTranslation: () => void;
  onOpenLorebook: () => void;
  onOpenContext: () => void;
  onOpenMemory: () => void;
  onOpenPersona: () => void;
  onRetryHistory: () => void;
  onLoadEarlier: () => void;
}

function initialOf(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") return "?";
  return Array.from(trimmed)[0] ?? "?";
}

function ErrorBanner(props: { t: RoleplayT; error: ClassifiedError; testId: string }): ReactNode {
  const { t, error, testId } = props;
  return (
    <div className={css.errorBanner} role="alert" data-testid={testId} data-error-kind={error.kind}>
      <div className={css.errorTitle}>{t(errorKindKey(error.kind))}</div>
      <div className={css.errorMessage}>{errorDetailText(error)}</div>
      {error.kind === "sessionMissing" && (
        <div className={css.errorHint}>{t("panel.roleplay.history.missingHint")}</div>
      )}
    </div>
  );
}

export function TavernView(props: TavernViewProps): ReactNode {
  const { t, conv, cards, personas, global: globalState, messages } = props;
  const [summaryOpen, setSummaryOpen] = useState(false);
  const isGroup = isGroupConversation(conv);
  const card = isGroup ? null : (cards.find((c) => c.id === conv.character_id) ?? null);
  const displayName = conversationCharacterName(conv, cards);
  const title = conversationTitle(conv, cards);
  const activePersona = personaForConversation(conv, personas, globalState);
  const speakerId = isGroup ? groupSpeakerId(conv) : null;
  const members = isGroup ? groupMemberCards(conv, cards) : [];
  const speakerCard = speakerId !== null ? (cards.find((c) => c.id === speakerId) ?? null) : null;
  const speakerName =
    speakerCard?.name !== undefined && speakerCard.name !== "" ? speakerCard.name : speakerId;
  const { mood } = conversationMood(conv, cards, messages);
  const greeting =
    messages.length === 0 && !props.historyLoading && props.historyError === null
      ? greetingFor(conv, cards, activePersona)
      : null;
  const loadedSpeakerCards = members.length;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (props.sending || props.generating) return;
    if (props.input.trim() === "") return;
    props.onSend(props.input);
  };

  return (
    <main className={css.main} data-testid="rp-tavern-view" data-session={conv.sessionId}>
      <header className={css.header} data-testid="rp-header">
        <div className={css.identity}>
          <div className={css.headerAvatar} data-testid="rp-avatar">
            {props.avatarUrl !== null ? (
              <img src={props.avatarUrl} alt={displayName} className={css.headerAvatarImg} />
            ) : (
              <span aria-hidden="true">{initialOf(displayName)}</span>
            )}
          </div>
          <div className={css.identityText}>
            <h3 className={css.identityName} data-testid="rp-character-name" title={title}>
              {displayName !== "" ? displayName : title}
            </h3>
            <div className={css.identityMeta}>
              {mood !== null && (
                <span className={css.moodChip} data-testid="rp-mood">
                  {t("panel.roleplay.mood", { mood: mood.label })}
                </span>
              )}
              {!isGroup && card === null && (
                <span className={css.warnChip} data-testid="rp-card-missing">
                  {t("panel.roleplay.cardMissing", {
                    id: conv.character_id !== "" ? conv.character_id : "?",
                  })}
                </span>
              )}
              {isGroup && (
                <span className={css.metaChip} data-testid="rp-group-count">
                  {t("panel.roleplay.group.count", {
                    n: conv.groupCharIds.length,
                    loaded: loadedSpeakerCards,
                  })}
                </span>
              )}
            </div>
          </div>
        </div>

        {isGroup && (
          <div className={css.groupBar} data-testid="rp-group-bar">
            <div className={css.groupMembers} data-testid="rp-group-members">
              {conv.groupCharIds.map((id) => {
                const member = cards.find((c) => c.id === id);
                const name = member?.name !== undefined && member.name !== "" ? member.name : id;
                return (
                  <span
                    key={id}
                    className={`${css.memberChip} ${id === speakerId ? css.memberChipActive : ""}`}
                    data-testid={`rp-member-${id}`}
                    data-active={id === speakerId ? "true" : "false"}
                  >
                    {name}
                  </span>
                );
              })}
            </div>
            <label className={css.control}>
              <span className={css.controlLabel}>{t("panel.roleplay.group.speaker")}</span>
              <select
                className={css.select}
                data-testid="rp-group-speaker-select"
                aria-label={t("panel.roleplay.group.speaker")}
                value={speakerId ?? ""}
                disabled={conv.autoRespond}
                onChange={(event) => props.onSetActiveChar(event.currentTarget.value)}
              >
                {conv.groupCharIds.map((id) => {
                  const member = cards.find((c) => c.id === id);
                  const name = member?.name !== undefined && member.name !== "" ? member.name : id;
                  return (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  );
                })}
              </select>
            </label>
            <span className={css.currentSpeaker} data-testid="rp-current-speaker">
              {t("panel.roleplay.group.currentSpeaker", { name: speakerName ?? "?" })}
            </span>
            <label className={css.checkboxLabel}>
              <input
                type="checkbox"
                data-testid="rp-group-auto"
                checked={conv.autoRespond}
                onChange={(event) => props.onToggleAutoRespond(event.currentTarget.checked)}
              />
              {t("panel.roleplay.group.auto")}
            </label>
          </div>
        )}

        <div className={css.toolbar}>
          <label className={css.control}>
            <span className={css.controlLabel}>{t("panel.roleplay.persona.convLabel")}</span>
            <select
              className={css.select}
              data-testid="rp-persona-select"
              aria-label={t("panel.roleplay.persona.convLabel")}
              value={conv.persona_id ?? ""}
              onChange={(event) =>
                props.onSetPersona(
                  event.currentTarget.value === "" ? null : event.currentTarget.value
                )
              }
            >
              <option value="">
                {activePersona !== null
                  ? t("panel.roleplay.persona.followActive", { name: activePersona.name })
                  : t("panel.roleplay.persona.followNone")}
              </option>
              {personas.map((persona) => (
                <option key={persona.id} value={persona.id}>
                  {persona.name !== "" ? persona.name : persona.id}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={css.toolButton}
            data-testid="rp-open-lorebook"
            onClick={props.onOpenLorebook}
          >
            {t("panel.roleplay.tool.lorebook", { n: conv.lorebookIds.length })}
          </button>
          <button
            type="button"
            className={css.toolButton}
            data-testid="rp-open-context"
            onClick={props.onOpenContext}
          >
            {t("panel.roleplay.tool.context")}
          </button>
          <button
            type="button"
            className={css.toolButton}
            data-testid="rp-open-memory"
            onClick={props.onOpenMemory}
          >
            {t("panel.roleplay.tool.memory")}
          </button>
          <button
            type="button"
            className={css.toolButton}
            data-testid="rp-open-persona"
            onClick={props.onOpenPersona}
          >
            {t("panel.roleplay.tool.persona")}
          </button>
          <label className={css.checkboxLabel}>
            <input
              type="checkbox"
              data-testid="rp-toggle-translation"
              checked={props.showTranslation}
              onChange={props.onToggleTranslation}
            />
            {t("panel.roleplay.translation.toggle")}
          </label>
        </div>
      </header>

      {conv.summary.trim() !== "" && (
        <section className={css.summaryBlock} data-testid="rp-summary">
          <button
            type="button"
            className={css.summaryToggle}
            data-testid="rp-summary-toggle"
            aria-expanded={summaryOpen}
            onClick={() => setSummaryOpen((open) => !open)}
          >
            {summaryOpen ? "▾" : "▸"} {t("panel.roleplay.summary.title")}
          </button>
          {summaryOpen && (
            <div className={css.summaryBody} data-testid="rp-summary-body">
              {conv.summary}
            </div>
          )}
        </section>
      )}

      {props.historyError !== null && (
        <div className={css.historyBanner}>
          <ErrorBanner t={t} error={props.historyError} testId="rp-history-error" />
          <button
            type="button"
            className={css.textButton}
            data-testid="rp-history-retry"
            onClick={props.onRetryHistory}
          >
            {t("panel.roleplay.retry")}
          </button>
        </div>
      )}

      <section className={css.messageArea} data-testid="rp-message-area">
        {props.hasMore && (
          <div className={css.loadEarlierRow}>
            <button
              type="button"
              className={css.textButton}
              data-testid="rp-load-earlier"
              disabled={props.loadingEarlier || props.historyLoading}
              onClick={props.onLoadEarlier}
            >
              {t("panel.roleplay.history.loadEarlier")}
            </button>
          </div>
        )}
        {props.historyLoading && (
          <div className={css.historyLoading} role="status" data-testid="rp-history-loading">
            {t("panel.roleplay.history.loading")}
          </div>
        )}
        {!props.historyLoading && props.historyError === null && (
          <MessageList
            t={t}
            conv={conv}
            messages={messages}
            cards={cards}
            activePersona={activePersona}
            showTranslation={props.showTranslation}
            generating={props.generating}
            greeting={greeting}
            onSwipe={props.onSwipe}
            onAddVariant={props.onAddVariant}
            onDeleteVariant={props.onDeleteVariant}
          />
        )}
      </section>

      <footer className={css.composer} data-testid="rp-composer">
        {props.sendError !== null && (
          <ErrorBanner t={t} error={props.sendError} testId="rp-send-error" />
        )}
        <div className={css.composerRow}>
          <textarea
            className={css.input}
            data-testid="rp-input"
            aria-label={t("panel.roleplay.input.label")}
            rows={2}
            value={props.input}
            placeholder={t("panel.roleplay.input.placeholder")}
            disabled={props.sending}
            onChange={(event) => props.onInputChange(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
          {props.generating ? (
            <button
              type="button"
              className={css.stopButton}
              data-testid="rp-cancel"
              onClick={props.onCancel}
            >
              {t("panel.roleplay.cancel")}
            </button>
          ) : (
            <button
              type="button"
              className={css.primaryButton}
              data-testid="rp-send"
              disabled={props.sending || props.input.trim() === ""}
              onClick={() => props.onSend(props.input)}
            >
              {props.sending ? t("panel.roleplay.sending") : t("panel.roleplay.send")}
            </button>
          )}
        </div>
        <div className={css.composerHint}>{t("panel.roleplay.input.hint")}</div>
      </footer>
    </main>
  );
}
