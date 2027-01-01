// panels/simulate/NewSimulationModal.tsx — 新建推演弹层（W8-C）：三张类型预设卡 + 世界观设定 + 高级选项。
// 创建流程（useSimulate.createSimulation）：session/create（同 id + agentPreset mychat-sim）→
// chat/sim.putConversation（mychat_sim 记录）→ 设为当前并深链 #/simulate?conv=<sessionId>。

import { useState, type ReactNode } from "react";
import { Button, Modal } from "@/ui/primitives";
import { describeSimError } from "./i18n";
import { PACINGS, STATE_MODES, STATE_UPDATES, TYPE_PRESETS, clampRounds } from "./logic";
import type { NewSimDraft, SimPacing, SimStateMode, SimStateUpdate, SimType } from "./types";
import type { SimController } from "./useSimulate";
import css from "./simulate.module.css";

export function NewSimulationModal({ c }: { c: SimController }): ReactNode {
  const { t } = c;
  const [draft, setDraft] = useState<NewSimDraft>(() => ({
    type: c.simDefaults.type,
    stateMode: c.simDefaults.stateMode,
    pacing: c.simDefaults.pacing,
    stateUpdate: c.simDefaults.stateUpdate,
    autoRounds: c.simDefaults.autoRounds,
    setup: c.simDefaults.setup,
    saveDefault: false,
  }));
  const [advanced, setAdvanced] = useState(false);
  const errView = c.createError === null ? null : describeSimError(t, c.createError);

  const pickType = (type: SimType): void => {
    const preset = TYPE_PRESETS.find((p) => p.type === type);
    if (preset === undefined) return;
    setDraft((d) => ({
      ...d,
      type: preset.type,
      stateMode: preset.stateMode,
      pacing: preset.pacing,
      stateUpdate: preset.stateUpdate,
    }));
  };

  const submit = (): void => {
    if (c.creating) return;
    void c.createSimulation(draft);
  };

  return (
    <Modal
      open
      onClose={c.closeNewModal}
      title={t("panel.simulate.newModal.title")}
      description={t("panel.simulate.newModal.subtitle")}
      closeLabel={t("panel.simulate.action.close")}
      footer={
        <div className={css.modalFooter}>
          <Button
            variant="outline"
            size="sm"
            data-testid="sim-new-cancel"
            onClick={c.closeNewModal}
          >
            {t("panel.simulate.action.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="sim-new-submit"
            disabled={c.creating}
            onClick={submit}
          >
            {c.creating ? t("panel.simulate.action.creating") : t("panel.simulate.newModal.create")}
          </Button>
        </div>
      }
    >
      <div className={css.form} data-testid="sim-new-form">
        {errView !== null && (
          <div className={css.formError} role="alert" data-testid="sim-new-error">
            <strong>{t("panel.simulate.newModal.createFailed")}</strong>
            <span>{errView.title}</span>
            <p className={css.errorHint}>{errView.hint}</p>
            {errView.code !== "" && <code className={css.errorCode}>{errView.code}</code>}
          </div>
        )}

        <div className={css.typeCards} role="group" aria-label={t("panel.simulate.newModal.title")}>
          {TYPE_PRESETS.map((p) => {
            const on = draft.type === p.type;
            return (
              <button
                key={p.type}
                type="button"
                className={css.typeCard}
                data-testid={`sim-type-${p.type}`}
                data-active={on ? "true" : "false"}
                aria-pressed={on}
                onClick={() => {
                  pickType(p.type);
                }}
              >
                <span className={css.typeCardTitle}>{t(`panel.simulate.type.${p.type}`)}</span>
                <span className={css.typeCardDesc}>{t(`panel.simulate.typeDesc.${p.type}`)}</span>
              </button>
            );
          })}
        </div>

        <label className={css.field}>
          <span className={css.fieldLabel}>{t("panel.simulate.newModal.setupLabel")}</span>
          <textarea
            className={css.textarea}
            data-testid="sim-new-setup"
            rows={4}
            value={draft.setup}
            placeholder={t("panel.simulate.newModal.setupPlaceholder")}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((d) => ({ ...d, setup: value }));
            }}
          />
        </label>

        <button
          type="button"
          className={css.linkButton}
          data-testid="sim-new-advanced"
          aria-expanded={advanced}
          onClick={() => {
            setAdvanced((v) => !v);
          }}
        >
          {advanced ? "▾" : "▸"} {t("panel.simulate.newModal.advanced")}
        </button>

        {advanced && (
          <div className={css.advancedBox} data-testid="sim-new-advanced-body">
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panel.simulate.newModal.stateMode")}</span>
              <select
                className={css.select}
                data-testid="sim-new-state-mode"
                value={draft.stateMode}
                onChange={(e) => {
                  const value = e.target.value as SimStateMode;
                  setDraft((d) => ({ ...d, stateMode: value }));
                }}
              >
                {STATE_MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`panel.simulate.stateMode.${m}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panel.simulate.newModal.pacing")}</span>
              <select
                className={css.select}
                data-testid="sim-new-pacing"
                value={draft.pacing}
                onChange={(e) => {
                  const value = e.target.value as SimPacing;
                  setDraft((d) => ({ ...d, pacing: value }));
                }}
              >
                {PACINGS.map((p) => (
                  <option key={p} value={p}>
                    {t(`panel.simulate.pacing.${p}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panel.simulate.newModal.stateUpdate")}</span>
              <select
                className={css.select}
                data-testid="sim-new-state-update"
                value={draft.stateUpdate}
                onChange={(e) => {
                  const value = e.target.value as SimStateUpdate;
                  setDraft((d) => ({ ...d, stateUpdate: value }));
                }}
              >
                {STATE_UPDATES.map((u) => (
                  <option key={u} value={u}>
                    {t(`panel.simulate.stateUpdate.${u}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className={css.field}>
              <span className={css.fieldLabel}>{t("panel.simulate.newModal.autoRounds")}</span>
              <input
                type="number"
                min={1}
                max={10}
                className={css.inputNumber}
                data-testid="sim-new-rounds"
                value={draft.autoRounds}
                onChange={(e) => {
                  const value = clampRounds(e.target.value === "" ? 1 : Number(e.target.value));
                  setDraft((d) => ({ ...d, autoRounds: value }));
                }}
              />
            </label>
          </div>
        )}

        <label className={css.checkRow}>
          <input
            type="checkbox"
            data-testid="sim-new-save-default"
            checked={draft.saveDefault}
            onChange={(e) => {
              const checked = e.target.checked;
              setDraft((d) => ({ ...d, saveDefault: checked }));
            }}
          />
          <span>{t("panel.simulate.newModal.saveDefault")}</span>
        </label>
      </div>
    </Modal>
  );
}
