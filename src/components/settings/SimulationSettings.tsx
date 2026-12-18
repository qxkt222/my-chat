// components/settings/SimulationSettings.tsx — 推演默认玩法（可保存）
//
// 之前的这个页面只有说明文字，配置只能在「新建推演」弹层里临时选。
// 现在把类型/状态跟踪/节奏/更新策略/回合数/世界观存成默认值，
// 新建推演时自动带入；点「保存」才写入，避免半途输入被当作已保存。

import { useState } from "react";
import { FlaskConical, Save } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { SimPacing, SimStateMode, SimStateUpdate, SimType } from "@/types";
import {
  loadSimDefaults,
  saveSimDefaults,
  type SimDefaults,
} from "@/stores/useSimulationStore/defaults";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { showToast } from "@/components/ui/Toast";
import { SIM_TYPE_DESC, SIM_TYPE_LABEL } from "@/components/simulation/presets";

export function SimulationSettings() {
  const t = useT();
  const [draft, setDraft] = useState<SimDefaults>(() => loadSimDefaults());
  const [dirty, setDirty] = useState(false);

  const patch = (p: Partial<SimDefaults>) => {
    setDraft((d) => ({ ...d, ...p }));
    setDirty(true);
  };

  const save = () => {
    saveSimDefaults({
      ...draft,
      autoRounds: Math.max(1, Math.min(10, Math.round(draft.autoRounds) || 1)),
    });
    setDirty(false);
    showToast("success", "推演默认配置已保存");
  };

  return (
    <div className="space-y-sp-4">
      <div className="flex items-center gap-sp-2">
        <FlaskConical className="h-4 w-4 text-blue-500" />
        <span className="text-fs-13 font-semibold text-ink">{t("sim.settingsTitle")}</span>
        <span className="text-fs-11 text-ink-mute">{t("sim.settingsSubtitle")}</span>
      </div>

      <div className="space-y-sp-3 rounded-[var(--radius-md)] border border-line bg-surface p-sp-3">
        <div className="grid grid-cols-2 gap-sp-3">
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("sim.new")} · 类型</span>
            <Select
              value={draft.type}
              onChange={(v) => patch({ type: v as SimType })}
              options={[
                { value: "story", label: SIM_TYPE_LABEL.story },
                { value: "sandbox", label: SIM_TYPE_LABEL.sandbox },
                { value: "tactical", label: SIM_TYPE_LABEL.tactical },
              ]}
            />
          </label>
          <label className="block space-y-sp-1">
            <span className="text-fs-12 font-medium text-ink-dim">{t("sim.stateModeLabel")}</span>
            <Select
              value={draft.stateMode}
              onChange={(v) => patch({ stateMode: v as SimStateMode })}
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
              onChange={(v) => patch({ pacing: v as SimPacing })}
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
              onChange={(v) => patch({ stateUpdate: v as SimStateUpdate })}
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
              onChange={(e) => patch({ autoRounds: Math.max(1, +e.target.value || 1) })}
            />
          </label>
        </div>

        <label className="block space-y-sp-1">
          <span className="text-fs-12 font-medium text-ink-dim">{t("sim.setupLabel")}</span>
          <Textarea
            value={draft.setup}
            onChange={(e) => patch({ setup: e.target.value })}
            rows={3}
            placeholder={t("sim.setupPlaceholder")}
          />
        </label>

        <div className="flex items-center justify-between">
          <span className="text-fs-11 text-ink-mute">
            {dirty ? "有未保存的修改" : "默认值会在「新建推演」时带入"}
          </span>
          <Button icon={<Save />} onClick={save} disabled={!dirty}>
            {t("team.save")}
          </Button>
        </div>
      </div>

      <div className="space-y-sp-2">
        {(["story", "sandbox", "tactical"] as const).map((type) => (
          <div key={type} className="rounded-[var(--radius-sm)] border border-line p-sp-3">
            <div className="mb-sp-1 text-fs-12 font-medium text-ink">{SIM_TYPE_LABEL[type]}</div>
            <p className="text-fs-11 leading-lh-body text-ink-mute">{SIM_TYPE_DESC[type]}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
