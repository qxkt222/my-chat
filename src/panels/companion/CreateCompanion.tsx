// panels/companion/CreateCompanion.tsx — 空态 / 「＋ 新伙伴」弹层共用：
// 「从角色卡选择」（characters/list → companion/create{characterId,name}）或「新建伙伴」
// （名字、头像、性格、说话风格、声线、口头禅 → companion/create{companion}）。
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { Button } from "@/ui/primitives";
import { ErrorBanner } from "./ErrorBanner";
import type { CompanionT } from "./i18n";
import { engineLabelKey } from "./logic";
import type { CardLite, VoiceEngine } from "./types";
import type { NewCompanionDraft } from "./useCompanion";
import css from "./companion.module.css";

const ENGINES: readonly VoiceEngine[] = ["sapi", "sherpa", "none"];

export interface CreateCompanionProps {
  t: CompanionT;
  cards: readonly CardLite[];
  busy: boolean;
  error: unknown;
  onCreateFromCard: (card: CardLite) => void;
  onCreateNew: (draft: NewCompanionDraft) => void;
  onGoCharacters: () => void;
}

export function CreateCompanion(props: CreateCompanionProps): ReactNode {
  const { t, cards, busy, error } = props;
  const [mode, setMode] = useState<"card" | "new">(cards.length > 0 ? "card" : "new");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [avatarPath, setAvatarPath] = useState("");
  const [personaPrompt, setPersonaPrompt] = useState("");
  const [speechStyle, setSpeechStyle] = useState("");
  const [greetingStyle, setGreetingStyle] = useState("");
  const [engine, setEngine] = useState<VoiceEngine>("sapi");
  const [voiceId, setVoiceId] = useState("");
  const [rate, setRate] = useState("0");
  const [formError, setFormError] = useState<string | null>(null);

  const selected = cards.find((card) => card.id === selectedId) ?? null;

  const submitNew = (): void => {
    if (busy) return;
    if (name.trim() === "") {
      setFormError(t("panel.companion.create.nameRequired"));
      return;
    }
    setFormError(null);
    const rateNum = Number(rate);
    props.onCreateNew({
      name,
      avatarPath,
      personaPrompt,
      speechStyle,
      greetingStyle,
      engine,
      voiceId,
      rate: Number.isFinite(rateNum) && rate.trim() !== "" ? rateNum : 0,
    });
  };

  return (
    <div className={css.create} data-testid="companion-create">
      <div className={css.createTabs} role="tablist" aria-label={t("panel.companion.create.title")}>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "card"}
          data-testid="companion-create-mode-card"
          className={clsx(css.createTab, mode === "card" && css.createTabActive)}
          onClick={() => setMode("card")}
        >
          {t("panel.companion.create.modeCard")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "new"}
          data-testid="companion-create-mode-new"
          className={clsx(css.createTab, mode === "new" && css.createTabActive)}
          onClick={() => setMode("new")}
        >
          {t("panel.companion.create.modeNew")}
        </button>
      </div>

      {error !== null && error !== undefined && (
        <ErrorBanner
          error={error}
          t={t}
          titleKey="panel.companion.error.title.create"
          testId="companion-create-error"
        />
      )}

      {mode === "card" ? (
        <div className={css.createBody} data-testid="companion-create-card-pane">
          <p className={css.hint}>{t("panel.companion.create.cardHint")}</p>
          {cards.length === 0 ? (
            <div className={css.emptyBox} data-testid="companion-create-no-cards">
              <p className={css.hint}>{t("panel.companion.create.noCards")}</p>
              <Button
                variant="outline"
                size="sm"
                data-testid="companion-create-go-characters"
                onClick={props.onGoCharacters}
              >
                {t("panel.companion.create.goCharacters")}
              </Button>
            </div>
          ) : (
            <>
              <ul className={css.cardList} data-testid="companion-card-list">
                {cards.map((card) => {
                  const on = card.id === selectedId;
                  const label = card.name.trim() !== "" ? card.name : card.id;
                  return (
                    <li
                      key={card.id}
                      className={clsx(css.cardItem, on && css.cardItemActive)}
                      data-testid={`companion-card-option-${card.id}`}
                    >
                      <button
                        type="button"
                        className={css.cardPick}
                        aria-pressed={on}
                        data-testid={`companion-card-pick-${card.id}`}
                        onClick={() => setSelectedId(card.id)}
                      >
                        <span className={css.cardName}>{label}</span>
                        {card.description.trim() !== "" && (
                          <span className={css.cardDesc}>{card.description}</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {selected !== null && (
                <div className={css.selectedBox} data-testid="companion-card-selected">
                  <span>
                    {t("panel.companion.create.selected", {
                      name: selected.name.trim() !== "" ? selected.name : selected.id,
                    })}
                  </span>
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid="companion-card-create"
                    disabled={busy}
                    onClick={() => props.onCreateFromCard(selected)}
                  >
                    {busy
                      ? t("panel.companion.create.creating")
                      : t("panel.companion.create.fromCard")}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <form
          className={css.createBody}
          data-testid="companion-create-new-pane"
          onSubmit={(event) => {
            event.preventDefault();
            submitNew();
          }}
        >
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("panel.companion.create.name")}</span>
            <input
              className={css.textInput}
              data-testid="companion-new-name"
              value={name}
              placeholder={t("panel.companion.create.namePlaceholder")}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("panel.companion.create.avatar")}</span>
            <input
              className={css.textInput}
              data-testid="companion-new-avatar"
              value={avatarPath}
              placeholder={t("panel.companion.create.avatarPlaceholder")}
              onChange={(event) => setAvatarPath(event.target.value)}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("panel.companion.create.persona")}</span>
            <textarea
              className={css.textArea}
              data-testid="companion-new-persona"
              rows={3}
              value={personaPrompt}
              placeholder={t("panel.companion.create.personaPlaceholder")}
              onChange={(event) => setPersonaPrompt(event.target.value)}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("panel.companion.create.speech")}</span>
            <input
              className={css.textInput}
              data-testid="companion-new-speech"
              value={speechStyle}
              placeholder={t("panel.companion.create.speechPlaceholder")}
              onChange={(event) => setSpeechStyle(event.target.value)}
            />
          </label>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("panel.companion.create.catchphrase")}</span>
            <input
              className={css.textInput}
              data-testid="companion-new-greeting"
              value={greetingStyle}
              placeholder={t("panel.companion.create.catchphrasePlaceholder")}
              onChange={(event) => setGreetingStyle(event.target.value)}
            />
          </label>
          <fieldset className={css.voiceGroup}>
            <legend className={css.fieldLabel}>{t("panel.companion.create.voice")}</legend>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panel.companion.create.engine")}</span>
              <select
                className={css.select}
                data-testid="companion-new-engine"
                value={engine}
                onChange={(event) => setEngine(event.target.value as VoiceEngine)}
              >
                {ENGINES.map((value) => (
                  <option key={value} value={value}>
                    {t(engineLabelKey(value))}
                  </option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panel.companion.create.voiceId")}</span>
              <input
                className={css.textInput}
                data-testid="companion-new-voiceid"
                value={voiceId}
                placeholder={t("panel.companion.create.voiceIdPlaceholder")}
                onChange={(event) => setVoiceId(event.target.value)}
              />
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panel.companion.create.rate")}</span>
              <input
                className={css.textInput}
                data-testid="companion-new-rate"
                type="number"
                min={-10}
                max={10}
                value={rate}
                onChange={(event) => setRate(event.target.value)}
              />
            </label>
          </fieldset>
          {formError !== null && (
            <p className={css.formError} role="alert" data-testid="companion-new-error">
              {formError}
            </p>
          )}
          <div className={css.formActions}>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              data-testid="companion-new-submit"
              disabled={busy}
            >
              {busy ? t("panel.companion.create.creating") : t("panel.companion.create.submit")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
