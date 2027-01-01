// panels/roleplay/SessionSlots.tsx — 会话记忆槽（mychat_tavern.conversations 的 passthrough 字段编辑）：
// 钉住区 pinned / 作者注 note / 摘要 summary / 会话变量 variables / 数据银行附件 attachments；
// 定时世界书 timedLore 由 kernel-rp 维护，这里只读展示。写入经 chat/tavern.patchConversation（父组件 onPatch）。
import { useState, type ReactNode } from "react";
import type { JsonObject } from "@/kernel/types";
import type { RoleplayT, RpAttachment, TavernConversation } from "./types";
import css from "./roleplay.module.css";

export interface SessionSlotsProps {
  t: RoleplayT;
  conv: TavernConversation;
  onPatch: (patch: JsonObject) => void;
}

function nextAttachmentId(): string {
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function attachmentToJson(attachment: RpAttachment): JsonObject {
  const out: JsonObject = { name: attachment.name, content: attachment.content };
  if (attachment.id !== undefined) out["id"] = attachment.id;
  return out;
}

export function SessionSlots(props: SessionSlotsProps): ReactNode {
  const { t, conv, onPatch } = props;
  const [pinnedDraft, setPinnedDraft] = useState(conv.pinned);
  const [noteDraft, setNoteDraft] = useState(conv.note);
  const [summaryDraft, setSummaryDraft] = useState(conv.summary);
  const [varKey, setVarKey] = useState("");
  const [varValue, setVarValue] = useState("");
  const [attName, setAttName] = useState("");
  const [attContent, setAttContent] = useState("");

  const variables = Object.entries(conv.variables);
  const stickyCount = conv.timedLore?.stickyContents.length ?? 0;
  const cooldownCount =
    conv.timedLore === null ? 0 : Object.keys(conv.timedLore.cooldownLeft).length;

  const addVariable = (): void => {
    const key = varKey.trim();
    if (key === "") return;
    onPatch({ variables: { ...conv.variables, [key]: varValue } });
    setVarKey("");
    setVarValue("");
  };

  const removeVariable = (key: string): void => {
    const next: Record<string, string> = { ...conv.variables };
    delete next[key];
    onPatch({ variables: next });
  };

  const addAttachment = (): void => {
    const name = attName.trim();
    if (name === "") return;
    const next: JsonObject[] = conv.attachments.map(attachmentToJson);
    next.push({ id: nextAttachmentId(), name, content: attContent });
    onPatch({ attachments: next });
    setAttName("");
    setAttContent("");
  };

  const removeAttachment = (index: number): void => {
    onPatch({
      attachments: conv.attachments.filter((_, i) => i !== index).map(attachmentToJson),
    });
  };

  return (
    <section className={css.slotSection} data-testid="rp-slots">
      <div className={css.subTitle}>{t("panel.roleplay.slots.title")}</div>

      <div className={css.slotGrid}>
        <label className={css.slotField}>
          <span className={css.controlLabel}>{t("panel.roleplay.slots.pinned")}</span>
          <textarea
            className={css.textArea}
            data-testid="rp-slot-pinned"
            rows={2}
            value={pinnedDraft}
            placeholder={t("panel.roleplay.slots.pinnedPlaceholder")}
            onChange={(event) => setPinnedDraft(event.currentTarget.value)}
          />
          <button
            type="button"
            className={css.textButton}
            data-testid="rp-slot-pinned-save"
            onClick={() => onPatch({ pinned: pinnedDraft })}
          >
            {t("panel.roleplay.slots.saveSlot")}
          </button>
        </label>

        <label className={css.slotField}>
          <span className={css.controlLabel}>{t("panel.roleplay.slots.note")}</span>
          <textarea
            className={css.textArea}
            data-testid="rp-slot-note"
            rows={2}
            value={noteDraft}
            placeholder={t("panel.roleplay.slots.notePlaceholder")}
            onChange={(event) => setNoteDraft(event.currentTarget.value)}
          />
          <button
            type="button"
            className={css.textButton}
            data-testid="rp-slot-note-save"
            onClick={() => onPatch({ note: noteDraft })}
          >
            {t("panel.roleplay.slots.saveSlot")}
          </button>
        </label>

        <label className={css.slotField}>
          <span className={css.controlLabel}>{t("panel.roleplay.slots.summary")}</span>
          <textarea
            className={css.textArea}
            data-testid="rp-slot-summary"
            rows={2}
            value={summaryDraft}
            placeholder={t("panel.roleplay.slots.summaryPlaceholder")}
            onChange={(event) => setSummaryDraft(event.currentTarget.value)}
          />
          <button
            type="button"
            className={css.textButton}
            data-testid="rp-slot-summary-save"
            onClick={() => onPatch({ summary: summaryDraft })}
          >
            {t("panel.roleplay.slots.saveSlot")}
          </button>
        </label>
      </div>

      <div className={css.subSection} data-testid="rp-slot-variables">
        <div className={css.controlLabel}>{t("panel.roleplay.slots.variables")}</div>
        <div className={css.inlineRow}>
          {variables.length === 0 && (
            <span className={css.hint} data-testid="rp-slot-variables-empty">
              {t("panel.roleplay.slots.variablesEmpty")}
            </span>
          )}
          {variables.map(([key, value]) => (
            <span key={key} className={css.memberChip} data-testid={`rp-slot-var-${key}`}>
              {key}={value}
              <button
                type="button"
                className={css.iconButton}
                data-testid={`rp-slot-var-delete-${key}`}
                aria-label={t("panel.roleplay.slots.removeVariable", { name: key })}
                onClick={() => removeVariable(key)}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
        <div className={css.inlineRow}>
          <input
            className={css.smallInput}
            data-testid="rp-slot-var-key"
            value={varKey}
            placeholder={t("panel.roleplay.slots.varKeyPlaceholder")}
            aria-label={t("panel.roleplay.slots.varKeyPlaceholder")}
            onChange={(event) => setVarKey(event.currentTarget.value)}
          />
          <input
            className={css.textInput}
            data-testid="rp-slot-var-value"
            value={varValue}
            placeholder={t("panel.roleplay.slots.varValuePlaceholder")}
            aria-label={t("panel.roleplay.slots.varValuePlaceholder")}
            onChange={(event) => setVarValue(event.currentTarget.value)}
          />
          <button
            type="button"
            className={css.textButton}
            data-testid="rp-slot-var-add"
            disabled={varKey.trim() === ""}
            onClick={addVariable}
          >
            {t("panel.roleplay.slots.addVariable")}
          </button>
        </div>
      </div>

      <div className={css.subSection} data-testid="rp-slot-attachments">
        <div className={css.controlLabel}>{t("panel.roleplay.slots.attachments")}</div>
        <div className={css.inlineRow}>
          {conv.attachments.length === 0 && (
            <span className={css.hint} data-testid="rp-slot-attachments-empty">
              {t("panel.roleplay.slots.attachmentsEmpty")}
            </span>
          )}
          {conv.attachments.map((attachment, index) => (
            <span
              key={attachment.id ?? `${attachment.name}-${index.toString()}`}
              className={css.memberChip}
              data-testid={`rp-slot-att-${attachment.id ?? index.toString()}`}
              title={attachment.content}
            >
              {attachment.name}
              <button
                type="button"
                className={css.iconButton}
                data-testid={`rp-slot-att-delete-${attachment.id ?? index.toString()}`}
                aria-label={t("panel.roleplay.slots.removeAttachment", { name: attachment.name })}
                onClick={() => removeAttachment(index)}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
        <div className={css.inlineRow}>
          <input
            className={css.smallInput}
            data-testid="rp-slot-att-name"
            value={attName}
            placeholder={t("panel.roleplay.slots.attNamePlaceholder")}
            aria-label={t("panel.roleplay.slots.attNamePlaceholder")}
            onChange={(event) => setAttName(event.currentTarget.value)}
          />
          <input
            className={css.textInput}
            data-testid="rp-slot-att-content"
            value={attContent}
            placeholder={t("panel.roleplay.slots.attContentPlaceholder")}
            aria-label={t("panel.roleplay.slots.attContentPlaceholder")}
            onChange={(event) => setAttContent(event.currentTarget.value)}
          />
          <button
            type="button"
            className={css.textButton}
            data-testid="rp-slot-att-add"
            disabled={attName.trim() === ""}
            onClick={addAttachment}
          >
            {t("panel.roleplay.slots.addAttachment")}
          </button>
        </div>
      </div>

      <div className={css.hint} data-testid="rp-slot-timedlore">
        {t("panel.roleplay.slots.timedLore", { sticky: stickyCount, cooldown: cooldownCount })}
      </div>
    </section>
  );
}
