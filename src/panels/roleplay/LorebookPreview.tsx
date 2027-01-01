// panels/roleplay/LorebookPreview.tsx — 世界书激活预览：合并来源（主世界书/全局启用/Persona/会话/角色卡）
// + 按当前历史与输入的关键词命中预估（`@/lib/rp-prompt` collectLorebookText）+ 全局启用/会话绑定开关。
import { useMemo, type ReactNode } from "react";
import type { CharacterCard, Persona } from "@/types";
import {
  personaForConversation,
  previewLorebookActivation,
  type LorebookActivationRow,
} from "./logic";
import type {
  LorebookRecord,
  LorebookSource,
  RoleplayT,
  RpMessageView,
  TavernConversation,
  TavernGlobal,
} from "./types";
import css from "./roleplay.module.css";

export interface LorebookPreviewProps {
  t: RoleplayT;
  conv: TavernConversation;
  cards: readonly CharacterCard[];
  personas: readonly Persona[];
  global: TavernGlobal;
  records: readonly LorebookRecord[];
  messages: readonly RpMessageView[];
  currentInput: string;
  onToggleGlobal: (id: string, on: boolean) => void;
  onToggleConversation: (id: string, on: boolean) => void;
  onClose: () => void;
}

function isRecordRow(row: LorebookActivationRow): boolean {
  return row.id !== "__main__" && !row.id.startsWith("card:");
}

export function LorebookPreview(props: LorebookPreviewProps): ReactNode {
  const { t, conv, cards, personas, global: globalState, records, messages, currentInput } = props;
  const persona = personaForConversation(conv, personas, globalState);
  const rows = useMemo(
    () =>
      previewLorebookActivation({
        global: globalState,
        records,
        persona,
        conv,
        cards,
        messages,
        currentInput,
      }),
    [globalState, records, persona, conv, cards, messages, currentInput]
  );
  const activeCount = rows.filter((row) => row.active).length;

  const sourcesText = (sources: readonly LorebookSource[]): string =>
    sources.length === 0
      ? t("panel.roleplay.lorebook.source.none")
      : sources.map((source) => t(`panel.roleplay.lorebook.source.${source}`)).join(" + ");

  return (
    <div
      className={css.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={t("panel.roleplay.lorebook.title")}
      data-testid="rp-lorebook-preview"
    >
      <div className={css.dialog}>
        <header className={css.dialogHead}>
          <h3 className={css.dialogTitle}>{t("panel.roleplay.lorebook.title")}</h3>
          <button
            type="button"
            className={css.iconButton}
            data-testid="rp-lorebook-close"
            aria-label={t("panel.roleplay.close")}
            title={t("panel.roleplay.close")}
            onClick={props.onClose}
          >
            ✕
          </button>
        </header>
        <div className={css.dialogBody}>
          <p className={css.hint} data-testid="rp-lorebook-meta">
            {t("panel.roleplay.lorebook.meta", { active: activeCount, total: rows.length })}
            {persona !== null
              ? ` · ${t("panel.roleplay.lorebook.personaLine", { name: persona.name })}`
              : ""}
          </p>

          {rows.length === 0 && (
            <p className={css.hint} data-testid="rp-lorebook-empty">
              {t("panel.roleplay.lorebook.empty")}
            </p>
          )}

          <ul className={css.plainList}>
            {rows.map((row) => {
              const globalOn = globalState.enabledLorebookIds.includes(row.id);
              const convOn = conv.lorebookIds.includes(row.id);
              return (
                <li
                  key={row.id}
                  className={css.listCard}
                  data-testid={`rp-lorebook-row-${row.id}`}
                  data-active={row.active ? "true" : "false"}
                >
                  <div className={css.listCardHead}>
                    <span className={css.subTitle}>{row.name !== "" ? row.name : row.id}</span>
                    <span
                      className={row.active ? css.okChip : css.metaChip}
                      data-testid={`rp-lorebook-state-${row.id}`}
                    >
                      {row.active
                        ? t("panel.roleplay.lorebook.active")
                        : t("panel.roleplay.lorebook.inactive")}
                    </span>
                    <span className={css.metaChip} data-testid={`rp-lorebook-sources-${row.id}`}>
                      {sourcesText(row.sources)}
                    </span>
                    <span className={css.metaChip} data-testid={`rp-lorebook-counts-${row.id}`}>
                      {t("panel.roleplay.lorebook.counts", {
                        enabled: row.enabledEntries,
                        total: row.entries,
                      })}
                    </span>
                  </div>

                  {isRecordRow(row) && (
                    <div className={css.listCardActions}>
                      <label className={css.checkboxLabel}>
                        <input
                          type="checkbox"
                          data-testid={`rp-lorebook-global-${row.id}`}
                          checked={globalOn}
                          onChange={(event) =>
                            props.onToggleGlobal(row.id, event.currentTarget.checked)
                          }
                        />
                        {t("panel.roleplay.lorebook.toggleGlobal")}
                      </label>
                      <label className={css.checkboxLabel}>
                        <input
                          type="checkbox"
                          data-testid={`rp-lorebook-conv-${row.id}`}
                          checked={convOn}
                          onChange={(event) =>
                            props.onToggleConversation(row.id, event.currentTarget.checked)
                          }
                        />
                        {t("panel.roleplay.lorebook.toggleConversation")}
                      </label>
                    </div>
                  )}

                  {row.active && (
                    <pre className={css.pre} data-testid={`rp-lorebook-hit-${row.id}`}>
                      {row.text !== "" ? row.text : t("panel.roleplay.lorebook.noHit")}
                    </pre>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
