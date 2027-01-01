// panels/roleplay/CardPickerDialog.tsx — 选卡对话框：单聊选一张角色卡 / 群聊多选（≥2）建群。
// 角色卡来自 `characters/list`（父组件已加载）；空态引导去「角色卡」面板。
import { useMemo, useState, type ReactNode } from "react";
import type { CharacterCard } from "@/types";
import type { RoleplayT } from "./types";
import css from "./roleplay.module.css";

export interface CardPickerDialogProps {
  t: RoleplayT;
  cards: readonly CharacterCard[];
  mode: "single" | "group";
  onPick: (cardIds: string[]) => void;
  onClose: () => void;
  onOpenCharacters: () => void;
}

export function CardPickerDialog(props: CardPickerDialogProps): ReactNode {
  const { t, cards, mode } = props;
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return [...cards];
    return cards.filter((card) =>
      [card.name, card.description, ...card.tags].some((text) => text.toLowerCase().includes(q))
    );
  }, [cards, query]);

  const toggle = (id: string): void => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const title =
    mode === "group" ? t("panel.roleplay.group.newTitle") : t("panel.roleplay.newChatTitle");

  return (
    <div
      className={css.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="rp-card-picker"
      data-mode={mode}
    >
      <div className={css.dialog}>
        <header className={css.dialogHead}>
          <h3 className={css.dialogTitle}>{title}</h3>
          <button
            type="button"
            className={css.iconButton}
            data-testid="rp-card-picker-close"
            aria-label={t("panel.roleplay.close")}
            title={t("panel.roleplay.close")}
            onClick={props.onClose}
          >
            ✕
          </button>
        </header>
        <div className={css.dialogBody}>
          <p className={css.hint}>
            {mode === "group" ? t("panel.roleplay.group.pickHint") : t("panel.roleplay.pickHint")}
          </p>
          <input
            className={css.textInput}
            data-testid="rp-card-search"
            value={query}
            placeholder={t("panel.roleplay.cardSearchPlaceholder")}
            aria-label={t("panel.roleplay.cardSearchPlaceholder")}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          {cards.length === 0 ? (
            <div className={css.emptyBox} data-testid="rp-card-picker-empty">
              <p className={css.hint}>{t("panel.roleplay.noCards")}</p>
              <button
                type="button"
                className={css.primaryButton}
                data-testid="rp-card-picker-goto"
                onClick={props.onOpenCharacters}
              >
                {t("panel.roleplay.goCharacters")}
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <p className={css.hint} data-testid="rp-card-picker-nomatch">
              {t("panel.roleplay.noCardMatch")}
            </p>
          ) : (
            <ul className={css.plainList} data-testid="rp-card-list">
              {filtered.map((card) => {
                const on = selected.includes(card.id);
                return (
                  <li
                    key={card.id}
                    className={css.listCard}
                    data-testid={`rp-card-option-${card.id}`}
                  >
                    {mode === "group" ? (
                      <label className={css.checkboxLabel}>
                        <input
                          type="checkbox"
                          data-testid={`rp-card-check-${card.id}`}
                          checked={on}
                          onChange={() => toggle(card.id)}
                        />
                        <span className={css.subTitle}>
                          {card.name !== "" ? card.name : card.id}
                        </span>
                      </label>
                    ) : (
                      <button
                        type="button"
                        className={css.convButton}
                        data-testid={`rp-card-pick-${card.id}`}
                        onClick={() => props.onPick([card.id])}
                      >
                        <span className={css.subTitle}>
                          {card.name !== "" ? card.name : card.id}
                        </span>
                      </button>
                    )}
                    {card.description !== "" && (
                      <div className={css.listCardBody}>{card.description}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {mode === "group" && cards.length > 0 && (
            <div className={css.inlineRow}>
              <button
                type="button"
                className={css.primaryButton}
                data-testid="rp-card-confirm"
                disabled={selected.length < 2}
                onClick={() => props.onPick(selected)}
              >
                {t("panel.roleplay.group.create", { n: selected.length })}
              </button>
              <span className={css.hint}>{t("panel.roleplay.group.need2")}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
