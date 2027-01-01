// panels/simulate/ConfigPanel.tsx — 推演配置弹层（W8-C）：世界观设定 / 状态跟踪 / 节奏 / 更新策略 / 轮数 /
// 钉住区 / 作者注 / 摘要 / 既定事实锚点 / 旁观模式。改动先落草稿，点「保存」才 chat.sim.patchConversation。
// 保存时若记录带 anchorDue / summaryDue（kernel-sim 记账），按当前消息数清除标记（见 logic.buildConfigPatch）。

import { useState, type ReactNode } from "react";
import { Button, Modal } from "@/ui/primitives";
import { PACINGS, STATE_MODES, STATE_UPDATES, clampRounds } from "./logic";
import type {
  SimConfigDraft,
  SimConversation,
  SimPacing,
  SimStateMode,
  SimStateUpdate,
} from "./types";
import type { SimController } from "./useSimulate";
import css from "./simulate.module.css";

function draftFrom(conv: SimConversation): SimConfigDraft {
  return {
    setup: conv.setup,
    stateMode: conv.stateMode,
    pacing: conv.pacing,
    stateUpdate: conv.stateUpdate,
    autoRounds: conv.autoRounds,
    pinned: conv.pinned,
    note: conv.note,
    summary: conv.summary,
    anchor: conv.anchor,
    observerMode: conv.observerMode,
  };
}

export interface ConfigPanelProps {
  c: SimController;
  conv: SimConversation;
}

export function ConfigPanel({ c, conv }: ConfigPanelProps): ReactNode {
  const { t } = c;
  const [draft, setDraft] = useState<SimConfigDraft>(() => draftFrom(conv));
  const [saving, setSaving] = useState(false);
  const saveError = c.notice !== null && c.notice.kind === "error" ? c.notice : null;
  const hasDue = conv.anchorDue || conv.summaryDue;

  const save = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    const ok = await c.saveConfig(draft);
    setSaving(false);
    if (ok) c.closeConfig();
  };

  return (
    <Modal
      open
      onClose={c.closeConfig}
      title={t("panel.simulate.config.title")}
      closeLabel={t("panel.simulate.action.close")}
      footer={
        <div className={css.modalFooter}>
          <Button
            variant="outline"
            size="sm"
            data-testid="sim-config-cancel"
            onClick={c.closeConfig}
          >
            {t("panel.simulate.action.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="sim-config-save"
            disabled={saving}
            onClick={() => {
              void save();
            }}
          >
            {saving ? t("panel.simulate.action.saving") : t("panel.simulate.action.save")}
          </Button>
        </div>
      }
    >
      <div className={css.form} data-testid="sim-config-form">
        {saveError !== null && (
          <div className={css.formError} role="alert" data-testid="sim-config-error">
            {t(saveError.key, saveError.vars)}
          </div>
        )}

        <label className={css.field}>
          <span className={css.fieldLabel}>{t("panel.simulate.config.setup")}</span>
          <textarea
            className={css.textarea}
            data-testid="sim-config-setup"
            rows={4}
            value={draft.setup}
            placeholder={t("panel.simulate.newModal.setupPlaceholder")}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((d) => ({ ...d, setup: value }));
            }}
          />
        </label>

        <div className={css.fieldRow}>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("panel.simulate.config.stateMode")}</span>
            <select
              className={css.select}
              data-testid="sim-config-state-mode"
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
            <span className={css.fieldLabel}>{t("panel.simulate.config.pacing")}</span>
            <select
              className={css.select}
              data-testid="sim-config-pacing"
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
        </div>

        <div className={css.fieldRow}>
          <label className={css.field}>
            <span className={css.fieldLabel}>{t("panel.simulate.config.stateUpdate")}</span>
            <select
              className={css.select}
              data-testid="sim-config-state-update"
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
            <span className={css.fieldLabel}>{t("panel.simulate.config.autoRounds")}</span>
            <input
              type="number"
              min={1}
              max={10}
              className={css.inputNumber}
              data-testid="sim-config-rounds"
              value={draft.autoRounds}
              onChange={(e) => {
                const value = clampRounds(e.target.value === "" ? 1 : Number(e.target.value));
                setDraft((d) => ({ ...d, autoRounds: value }));
              }}
            />
          </label>
        </div>

        <label className={css.field}>
          <span className={css.fieldLabel}>{t("panel.simulate.config.pinned")}</span>
          <textarea
            className={css.textarea}
            data-testid="sim-config-pinned"
            rows={2}
            value={draft.pinned}
            placeholder={t("panel.simulate.config.pinnedPlaceholder")}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((d) => ({ ...d, pinned: value }));
            }}
          />
        </label>

        <label className={css.field}>
          <span className={css.fieldLabel}>{t("panel.simulate.config.note")}</span>
          <textarea
            className={css.textarea}
            data-testid="sim-config-note"
            rows={2}
            value={draft.note}
            placeholder={t("panel.simulate.config.notePlaceholder")}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((d) => ({ ...d, note: value }));
            }}
          />
        </label>

        <label className={css.field}>
          <span className={css.fieldLabel}>
            {t("panel.simulate.config.summary")}
            {conv.summaryDue && (
              <span className={css.dueBadge} data-testid="sim-config-due-summary">
                {t("panel.simulate.due.summary")}
              </span>
            )}
          </span>
          <textarea
            className={css.textarea}
            data-testid="sim-config-summary"
            rows={3}
            value={draft.summary}
            placeholder={t("panel.simulate.config.summaryPlaceholder")}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((d) => ({ ...d, summary: value }));
            }}
          />
        </label>

        <label className={css.field}>
          <span className={css.fieldLabel}>
            {t("panel.simulate.config.anchor")}
            {conv.anchorDue && (
              <span className={css.dueBadge} data-testid="sim-config-due-anchor">
                {t("panel.simulate.due.anchor")}
              </span>
            )}
          </span>
          <textarea
            className={css.textarea}
            data-testid="sim-config-anchor"
            rows={3}
            value={draft.anchor}
            placeholder={t("panel.simulate.config.anchorPlaceholder")}
            onChange={(e) => {
              const value = e.target.value;
              setDraft((d) => ({ ...d, anchor: value }));
            }}
          />
        </label>

        <label className={css.checkRow}>
          <input
            type="checkbox"
            data-testid="sim-config-observer"
            checked={draft.observerMode}
            onChange={(e) => {
              const checked = e.target.checked;
              setDraft((d) => ({ ...d, observerMode: checked }));
            }}
          />
          <span>{t("panel.simulate.config.observer")}</span>
        </label>

        {hasDue && (
          <p className={css.hint} data-testid="sim-config-due-note">
            {t("panel.simulate.config.dueNote")}
          </p>
        )}
      </div>
    </Modal>
  );
}
