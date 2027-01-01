// panels/roleplay/ContextViewer.tsx — 上下文查看器：本地 prompt 拼装预估（stable/lorebook/summary/depth）
// + 动态注入项汇总 + kernel-rp 注入回执（`source.injections` / `mychat/message-meta.injections`）。
import { useMemo, type ReactNode } from "react";
import type { JsonObject } from "@/kernel/types";
import type { CharacterCard, Persona } from "@/types";
import { buildContextPreview } from "./logic";
import { SessionSlots } from "./SessionSlots";
import type {
  LorebookRecord,
  RoleplayT,
  RpInjectionSummary,
  RpMessageView,
  TavernConversation,
  TavernGlobal,
} from "./types";
import css from "./roleplay.module.css";

export interface ContextViewerProps {
  t: RoleplayT;
  conv: TavernConversation;
  cards: readonly CharacterCard[];
  personas: readonly Persona[];
  global: TavernGlobal;
  records: readonly LorebookRecord[];
  messages: readonly RpMessageView[];
  injections: readonly RpInjectionSummary[];
  currentInput: string;
  onPatch: (patch: JsonObject) => void;
  onClose: () => void;
}

export function ContextViewer(props: ContextViewerProps): ReactNode {
  const {
    t,
    conv,
    cards,
    personas,
    global: globalState,
    records,
    messages,
    injections,
    currentInput,
  } = props;
  const preview = useMemo(
    () =>
      buildContextPreview({
        conv,
        cards,
        personas,
        global: globalState,
        records,
        messages,
        currentInput,
      }),
    [conv, cards, personas, globalState, records, messages, currentInput]
  );
  const recentInjections = useMemo(() => [...injections].reverse().slice(0, 5), [injections]);

  return (
    <div
      className={css.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={t("panel.roleplay.context.title")}
      data-testid="rp-context-viewer"
    >
      <div className={css.dialog}>
        <header className={css.dialogHead}>
          <h3 className={css.dialogTitle}>{t("panel.roleplay.context.title")}</h3>
          <button
            type="button"
            className={css.iconButton}
            data-testid="rp-context-close"
            aria-label={t("panel.roleplay.close")}
            title={t("panel.roleplay.close")}
            onClick={props.onClose}
          >
            ✕
          </button>
        </header>
        <div className={css.dialogBody}>
          <p className={css.hint} data-testid="rp-context-meta">
            {t(`panel.roleplay.context.mode.${preview.mode}`)} ·{" "}
            {t("panel.roleplay.context.totalTokens", { n: preview.totalTokens })}
          </p>
          {preview.mode === "none" && (
            <p className={css.hint} data-testid="rp-context-empty">
              {t("panel.roleplay.context.noCard")}
            </p>
          )}
          {preview.segments.map((segment) => (
            <section
              key={segment.key}
              className={css.segment}
              data-testid={`rp-context-seg-${segment.key}`}
            >
              <div className={css.segmentHead}>
                <span className={css.segmentName}>
                  {t(`panel.roleplay.context.seg.${segment.key}`)}
                </span>
                <span className={css.segmentTokens}>
                  {t("panel.roleplay.context.tokens", { n: segment.tokens })}
                </span>
              </div>
              <pre className={css.pre}>
                {segment.text !== "" ? segment.text : t("panel.roleplay.context.empty")}
              </pre>
            </section>
          ))}

          <section className={css.segment} data-testid="rp-context-dynamic">
            <div className={css.segmentHead}>
              <span className={css.segmentName}>{t("panel.roleplay.context.dynamic")}</span>
            </div>
            <ul className={css.plainList}>
              <li data-testid="rp-context-dyn-lorebooks">
                {t("panel.roleplay.context.activeLorebooks", { n: preview.lorebookIds.length })}
              </li>
              <li data-testid="rp-context-dyn-pinned">
                {t("panel.roleplay.context.pinned", { n: preview.dynamic.pinnedChars })}
              </li>
              <li data-testid="rp-context-dyn-note">
                {t("panel.roleplay.context.note", { n: preview.dynamic.noteChars })}
              </li>
              <li data-testid="rp-context-dyn-variables">
                {t("panel.roleplay.context.variables", { n: preview.dynamic.variableCount })}
              </li>
              <li data-testid="rp-context-dyn-attachments">
                {t("panel.roleplay.context.attachments", { n: preview.dynamic.attachmentCount })}
              </li>
            </ul>
          </section>

          <SessionSlots key={conv.sessionId} t={t} conv={conv} onPatch={props.onPatch} />

          <section className={css.segment} data-testid="rp-context-injections">
            <div className={css.segmentHead}>
              <span className={css.segmentName}>{t("panel.roleplay.context.injections")}</span>
            </div>
            {recentInjections.length === 0 ? (
              <p className={css.hint} data-testid="rp-context-injections-empty">
                {t("panel.roleplay.context.injectionsEmpty")}
              </p>
            ) : (
              <ul className={css.plainList}>
                {recentInjections.map((receipt, index) => (
                  <li
                    key={`${receipt.seq}-${index.toString()}`}
                    className={css.injectionRow}
                    data-testid={`rp-injection-${index.toString()}`}
                  >
                    {t("panel.roleplay.context.injectionLine", {
                      plugin: receipt.plugin !== "" ? receipt.plugin : "?",
                      kind: receipt.kind !== "" ? receipt.kind : "?",
                      bytes: receipt.bytes,
                      chars: receipt.chars,
                      hits: receipt.lorebookHits,
                      sections: receipt.sections.length > 0 ? receipt.sections.join(", ") : "-",
                      truncated: receipt.truncated ? t("panel.roleplay.context.truncated") : "",
                    })}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className={css.hint} data-testid="rp-context-disclaimer">
            {t("panel.roleplay.context.disclaimer")}
          </p>
        </div>
      </div>
    </div>
  );
}
