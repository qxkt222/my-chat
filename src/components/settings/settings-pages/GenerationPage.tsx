// settings-pages/GenerationPage.tsx — 设置 → 生成。
//
// 两种保存语义在同一页里分工明确：
//   · 开关（思考 / 记忆卡 / 临时会话）——即时保存，切换后立刻写库；
//   · 表单（温度 / 最大 token / 停止串）——草稿，显式「保存」才提交；
//     停止串额外保留 blur 落盘（旧行为 T-027，用户点走就生效）。
// 页面把「有未保存草稿」上报给 SettingsPanel，切子页时由它弹确认。

import { useCallback, useState } from "react";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useChatStore } from "@/stores/useChatStore";
import { useT } from "@/lib/i18n";
import { showToast } from "@/components/ui/Toast";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Switch } from "@/components/ui/Switch";
import { SamplerManager } from "../SamplerManager";
import { BudgetPanel } from "../BudgetPanel";

export interface GenerationPageProps {
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
}

/** 停止串落盘格式：每行一个，去首尾空白、丢空行。
 *  ⚠️ 只在 blur / 保存时解析 —— 输入期间必须保留 textarea 原文（含换行），
 *  否则回车产生的尾随换行会被当场吞掉，用户敲不出第二行（T-027）。 */
function parseStoppingStrings(text: string): string[] {
  return text
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * 外层只负责「scope 变化 → 重挂表单」：用 key 强制重新初始化，而不是在
 * effect 里 setState（那样会多一轮渲染，且旧值可能被无关更新覆盖）。
 */
export function GenerationPage(props: GenerationPageProps) {
  const scope = useSettingsStore((state) => state.scope);
  return <GenerationContent key={scope} {...props} />;
}

function GenerationContent({ onDirtyChange }: GenerationPageProps) {
  const t = useT();
  const s = useSettingsStore();
  const workAutoSummarize = useChatStore((state) => state.workAutoSummarize);
  const workTempMode = useChatStore((state) => state.workTempMode);

  const [temp, setTemp] = useState(
    () => useSettingsStore.getState().defaultParameters.temperature ?? 0.7
  );
  const [maxT, setMaxT] = useState(
    () => useSettingsStore.getState().defaultParameters.max_tokens ?? 2048
  );
  const [stoppingDraft, setStoppingDraft] = useState(() =>
    (useSettingsStore.getState().stoppingStrings || []).join("\n")
  );
  const [dirty, setDirty] = useState(false);

  // SettingsPanel 用 useCallback 传稳定的 setState，直接进依赖即可。
  const markDirty = useCallback(
    (value: boolean) => {
      setDirty(value);
      onDirtyChange?.(value);
    },
    [onDirtyChange]
  );

  /** 把停止串草稿解析后落盘；与已存值相同则跳过（blur 与保存不重复写）。 */
  const commitStoppingStrings = async (): Promise<void> => {
    const next = parseStoppingStrings(stoppingDraft);
    const prev = useSettingsStore.getState().stoppingStrings || [];
    if (next.length === prev.length && next.every((v, i) => v === prev[i])) return;
    await useSettingsStore.getState().setStoppingStrings(next);
  };

  const save = async (): Promise<void> => {
    try {
      await commitStoppingStrings();
      useSettingsStore.getState().setDefaultParameters({ temperature: temp, max_tokens: maxT });
      await useSettingsStore.getState().save();
    } catch (e) {
      showToast("error", `${t("settings.saveFailed")} ${String(e)}`);
      return;
    }
    markDirty(false);
    showToast("success", t("settings.savedToast"));
  };

  /** 思考/强度是即时生效的：floating promise 必须显式 catch 并提示。 */
  const persistThinking = () => {
    void useSettingsStore
      .getState()
      .save()
      .catch((e: unknown) => {
        showToast("error", `${t("settings.saveFailed")} ${String(e)}`);
      });
  };

  return (
    <div className="space-y-sp-4">
      <div className="flex items-center gap-sp-2">
        <p className="text-fs-12 text-ink-mute">{t("settings.generationHint")}</p>
        {dirty && <Badge tone="warning">{t("settings.dirty")}</Badge>}
      </div>

      <Card
        title={
          <span className="flex items-center gap-sp-2">
            {t("settings.defaults")}
            <Badge tone="neutral">{t("settings.draftTag")}</Badge>
          </span>
        }
        actions={
          <Button size="sm" onClick={() => void save()}>
            {t("settings.save")}
          </Button>
        }
        bodyClassName="space-y-sp-4"
      >
        <div id="setting-generation-temperature" data-setting-item>
          <div className="flex items-center gap-sp-3">
            <label className="w-28 shrink-0 text-fs-12 text-ink-dim" htmlFor="gen-temperature">
              {t("settings.temperature")}
            </label>
            <input
              id="gen-temperature"
              type="range"
              min="0"
              max="2"
              step="0.1"
              value={temp}
              onChange={(e) => {
                setTemp(Number(e.target.value));
                markDirty(true);
              }}
              className="h-1.5 flex-1 cursor-pointer accent-blue-500"
            />
            <span className="w-10 text-right text-fs-12 tabular-nums text-ink">{temp}</span>
          </div>
        </div>

        <div
          id="setting-generation-max-tokens"
          data-setting-item
          className="flex max-w-[420px] items-center gap-sp-3"
        >
          <label className="w-28 shrink-0 text-fs-12 text-ink-dim" htmlFor="gen-max-tokens">
            {t("settings.maxTokens")}
          </label>
          <Input
            id="gen-max-tokens"
            type="number"
            min={1}
            className="max-w-[160px]"
            value={maxT}
            onChange={(e) => {
              setMaxT(Number(e.target.value) || 2048);
              markDirty(true);
            }}
          />
        </div>

        <div id="setting-generation-stopping-strings" data-setting-item>
          <label className="mb-sp-1 block text-fs-12 text-ink-dim" htmlFor="gen-stopping-strings">
            {t("settings.stoppingStrings")}
          </label>
          <Textarea
            id="gen-stopping-strings"
            rows={3}
            value={stoppingDraft}
            placeholder={"每行一个停止串,如:\n</s>\n<|im_end|>"}
            onChange={(e) => {
              setStoppingDraft(e.target.value);
              markDirty(true);
            }}
            onBlur={() => {
              void commitStoppingStrings();
            }}
          />
          <p className="mt-sp-1 text-fs-11 text-ink-mute">{t("settings.stoppingStringsHint")}</p>
        </div>
      </Card>

      <Card
        title={
          <span className="flex items-center gap-sp-2">
            {t("settings.behavior")}
            <Badge tone="blue">{t("settings.instantTag")}</Badge>
          </span>
        }
        bodyClassName="space-y-sp-3"
      >
        <div
          id="setting-generation-thinking"
          data-setting-item
          className="flex items-center gap-sp-3"
        >
          <Switch
            checked={s.thinkingEnabled}
            label={t("settings.thinking")}
            onChange={(checked) => {
              useSettingsStore.getState().setThinkingConfig(checked, s.reasoningEffort);
              persistThinking();
            }}
          />
          <span className="text-fs-11 text-ink-mute">{t("settings.thinkingHint")}</span>
        </div>

        <div
          id="setting-generation-effort"
          data-setting-item
          className="flex items-center gap-sp-3"
        >
          <span className="w-28 shrink-0 text-fs-12 text-ink-dim">{t("settings.effort")}</span>
          <select
            aria-label={t("settings.effort")}
            value={s.reasoningEffort}
            onChange={(e) => {
              const raw = e.target.value;
              const effort = raw === "low" || raw === "medium" || raw === "max" ? raw : "high";
              useSettingsStore.getState().setThinkingConfig(s.thinkingEnabled, effort);
              persistThinking();
            }}
            className="rounded-[var(--radius-sm)] border border-line bg-surface px-sp-2 py-sp-1 text-fs-13 text-ink focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="max">Max</option>
          </select>
          <span className="text-fs-11 text-ink-mute">{t("settings.effortHint")}</span>
        </div>

        <div
          id="setting-generation-auto-summarize"
          data-setting-item
          className="flex items-center gap-sp-3"
        >
          <Switch
            checked={workAutoSummarize}
            label={t("settings.workAutoSummarize")}
            onChange={(checked) => useChatStore.getState().setWorkAutoSummarize(checked)}
          />
          <span className="text-fs-11 text-ink-mute">{t("settings.workAutoSummarizeHint")}</span>
        </div>

        <div
          id="setting-generation-temp-mode"
          data-setting-item
          className="flex items-center gap-sp-3"
        >
          <Switch
            checked={workTempMode}
            label={t("settings.workTempMode")}
            onChange={(checked) => useChatStore.getState().setWorkTempMode(checked)}
          />
          <span className="text-fs-11 text-ink-mute">{t("settings.workTempModeHint")}</span>
        </div>
      </Card>

      <div id="setting-generation-sampler" data-setting-item>
        <Card title={t("settings.sampler")} bodyClassName="space-y-sp-3">
          <SamplerManager />
        </Card>
      </div>

      <div id="setting-generation-budget" data-setting-item>
        <Card title={t("settings.budget")}>
          <BudgetPanel />
        </Card>
      </div>
    </div>
  );
}
