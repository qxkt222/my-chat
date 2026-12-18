// components/simulation/SimulationConfigPanel.tsx — 推演会话配置（可保存）
//
// 顶栏「推演配置」打开：世界观/规则、状态跟踪方式、节奏、更新策略、回合数、
// 模型与采样器、观察者模式。改动先落在草稿里，点「保存」才 patch 落盘，
// 避免像旧版顶栏那样每改一个下拉就写一次盘。

import { useState } from "react";
import { useSimulationStore } from "@/stores/useSimulationStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import type { SimulationConversation, SimPacing, SimStateMode, SimStateUpdate } from "@/types";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { showToast } from "@/components/ui/Toast";

interface Draft {
  setup: string;
  worldState: string;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
  autoRounds: number;
  modelName: string;
  samplerPresetId: string;
  observerMode: boolean;
}

function draftFrom(conv: SimulationConversation): Draft {
  return {
    setup: conv.setup,
    worldState: conv.worldState,
    stateMode: conv.stateMode,
    pacing: conv.pacing,
    stateUpdate: conv.stateUpdate,
    autoRounds: conv.autoRounds,
    modelName: conv.model_name ?? "",
    samplerPresetId: conv.samplerPresetId ?? "",
    observerMode: !!conv.observerMode,
  };
}

export function SimulationConfigPanel({
  conv,
  onClose,
}: {
  conv: SimulationConversation;
  onClose: () => void;
}) {
  const t = useT();
  const patch = useSimulationStore((s) => s.patch);
  const models = useSettingsStore((s) => s.models);
  const samplerPresets = useSettingsStore((s) => s.samplerPresets);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(conv));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await patch(conv.id, {
        setup: draft.setup,
        worldState: draft.worldState,
        stateMode: draft.stateMode,
        pacing: draft.pacing,
        stateUpdate: draft.stateUpdate,
        autoRounds: Math.max(1, Math.min(10, Math.round(draft.autoRounds) || 1)),
        model_name: draft.modelName || undefined,
        samplerPresetId: draft.samplerPresetId || undefined,
        observerMode: draft.observerMode,
      });
      showToast("success", "推演配置已保存");
      onClose();
    } catch (e) {
      showToast("error", `保存失败：${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="推演配置"
      width={560}
      footer={
        <div className="flex justify-end gap-sp-2">
          <Button variant="ghost" onClick={onClose}>
            {t("settings.cancel")}
          </Button>
          <Button loading={saving} onClick={() => void save()}>
            {t("team.save")}
          </Button>
        </div>
      }
    >
      <div className="space-y-sp-3">
        <label className="block space-y-sp-1">
          <span className="text-fs-12 font-medium text-ink-dim">{t("sim.setupLabel")}</span>
          <Textarea
            value={draft.setup}
            onChange={(e) => setDraft((d) => ({ ...d, setup: e.target.value }))}
            rows={4}
            placeholder={t("sim.setupPlaceholder")}
          />
        </label>

        <label className="block space-y-sp-1">
          <span className="text-fs-12 font-medium text-ink-dim">世界状态</span>
          <Textarea
            value={draft.worldState}
            onChange={(e) => setDraft((d) => ({ ...d, worldState: e.target.value }))}
            rows={3}
            placeholder="当前世界状态（可手动修正；自动同步会覆盖）"
          />
        </label>

        <div className="grid grid-cols-2 gap-sp-3">
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("sim.stateModeLabel")}</span>
            <Select
              value={draft.stateMode}
              onChange={(v) => setDraft((d) => ({ ...d, stateMode: v as SimStateMode }))}
              options={[
                { value: "text", label: t("sim.stateMode.text") },
                { value: "table", label: t("sim.stateMode.table") },
                { value: "none", label: t("sim.stateMode.none") },
              ]}
            />
          </label>
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("sim.pacingLabel")}</span>
            <Select
              value={draft.pacing}
              onChange={(v) => setDraft((d) => ({ ...d, pacing: v as SimPacing }))}
              options={[
                { value: "turn", label: t("sim.pacing.turn") },
                { value: "time", label: t("sim.pacing.time") },
                { value: "auto", label: t("sim.pacing.auto") },
              ]}
            />
          </label>
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("sim.stateUpdateLabel")}</span>
            <Select
              value={draft.stateUpdate}
              onChange={(v) => setDraft((d) => ({ ...d, stateUpdate: v as SimStateUpdate }))}
              options={[
                { value: "every", label: t("sim.stateUpdate.every") },
                { value: "lazy", label: t("sim.stateUpdate.lazy") },
                { value: "inline", label: t("sim.stateUpdate.inline") },
              ]}
            />
          </label>
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("sim.autoRounds")}</span>
            <Input
              type="number"
              min={1}
              max={10}
              value={draft.autoRounds}
              onChange={(e) =>
                setDraft((d) => ({ ...d, autoRounds: Math.max(1, +e.target.value || 1) }))
              }
            />
          </label>
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("tavern.model")}</span>
            <Select
              value={draft.modelName}
              onChange={(v) => setDraft((d) => ({ ...d, modelName: v }))}
              options={[
                { value: "", label: t("tavern.modelGlobal", { name: "全局" }) },
                ...models.map((m) => ({ value: m.name, label: m.name })),
              ]}
            />
          </label>
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("tavern.sampler")}</span>
            <Select
              value={draft.samplerPresetId}
              onChange={(v) => setDraft((d) => ({ ...d, samplerPresetId: v }))}
              options={[
                { value: "", label: t("tavern.samplerDefault") },
                ...samplerPresets.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </label>
        </div>

        <div className="flex items-center gap-sp-2">
          <Switch
            checked={draft.observerMode}
            onChange={(v) => setDraft((d) => ({ ...d, observerMode: v }))}
            label={t("sim.observer")}
          />
          <span className="text-fs-11 text-ink-mute">{t("sim.observerHint")}</span>
        </div>
      </div>
    </Dialog>
  );
}
