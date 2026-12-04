import { useSettingsStore } from "@/stores/useSettingsStore";
import { applyFontSize } from "@/stores/useAppConfigStore";
import { useChatStore } from "@/stores/useChatStore";
import { useT } from "@/lib/i18n";

type SettingsStore = ReturnType<typeof useSettingsStore.getState>;

export interface GeneralTabProps {
  fontSize: "small" | "medium" | "large";
  setFontSize: (value: "small" | "medium" | "large") => void;
  locale: "zh" | "en";
  setLocale: (value: "zh" | "en") => void;
  temp: number;
  setTemp: (value: number) => void;
  maxT: number;
  setMaxT: (value: number) => void;
  stoppingDraft: string;
  setStoppingDraft: (value: string) => void;
  commitStoppingStrings: () => Promise<void>;
  saveThinkingConfig: () => void;
  workAutoSummarize: boolean;
  workTempMode: boolean;
  s: SettingsStore;
}

/** 设置弹窗「通用」tab：字号/语言/思考开关/采样默认值/自动记忆/停止串。 */
export function GeneralTab({
  fontSize,
  setFontSize,
  locale,
  setLocale,
  temp,
  setTemp,
  maxT,
  setMaxT,
  stoppingDraft,
  setStoppingDraft,
  commitStoppingStrings,
  saveThinkingConfig,
  workAutoSummarize,
  workTempMode,
  s,
}: GeneralTabProps) {
  const t = useT();

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">{t("settings.fontSize")}:</label>
        <select
          value={fontSize}
          onChange={(e) => {
            setFontSize(e.target.value as "small" | "medium" | "large");
            applyFontSize(e.target.value as "small" | "medium" | "large");
          }}
          className="w-24 px-2 py-1 text-xs bg-background border border-input rounded"
        >
          <option value="small">{t("settings.small")}</option>
          <option value="medium">{t("settings.medium")}</option>
          <option value="large">{t("settings.large")}</option>
        </select>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">{t("settings.language")}:</label>
        <select
          value={locale}
          onChange={(e) => setLocale(e.target.value as "zh" | "en")}
          className="w-24 px-2 py-1 text-xs bg-background border border-input rounded"
        >
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </div>
      {/* Reasoning / thinking controls (DeepSeek v4 etc.) */}
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">{t("settings.thinking")}:</label>
        <button
          onClick={() => {
            s.setThinkingConfig(!s.thinkingEnabled, s.reasoningEffort);
            saveThinkingConfig();
          }}
          className={`px-3 py-1 text-xs rounded border transition-colors ${s.thinkingEnabled ? "bg-primary/20 border-primary text-primary" : "border-input bg-background text-muted-foreground"}`}
        >
          {s.thinkingEnabled ? t("settings.thinkingOn") : t("settings.thinkingOff")}
        </button>
        <span className="text-[10px] text-muted-foreground">{t("settings.thinkingHint")}</span>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">{t("settings.effort")}:</label>
        <select
          value={s.reasoningEffort}
          onChange={(e) => {
            s.setThinkingConfig(
              s.thinkingEnabled,
              e.target.value as "low" | "medium" | "high" | "max"
            );
            saveThinkingConfig();
          }}
          className="w-24 px-2 py-1 text-xs bg-background border border-input rounded"
        >
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="max">Max</option>
        </select>
        <span className="text-[10px] text-muted-foreground">{t("settings.effortHint")}</span>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">{t("settings.temperature")}:</label>
        <input
          type="range"
          min="0"
          max="2"
          step="0.1"
          value={temp}
          onChange={(e) => setTemp(+e.target.value)}
          className="flex-1"
        />
        <span className="text-xs w-8 text-right">{temp}</span>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">{t("settings.maxTokens")}:</label>
        <input
          type="number"
          value={maxT}
          onChange={(e) => setMaxT(+e.target.value || 2048)}
          className="w-24 px-2 py-1 text-xs bg-background border border-input rounded"
        />
      </div>
      {/* 工作模式自动记忆(记忆卡):历史超阈值自动摘要注入上下文,省 token 保记忆 */}
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">
          {t("settings.workAutoSummarize")}:
        </label>
        <button
          onClick={() => useChatStore.getState().setWorkAutoSummarize(!workAutoSummarize)}
          className={`px-3 py-1 text-xs rounded border transition-colors ${workAutoSummarize ? "bg-primary/20 border-primary text-primary" : "border-input bg-background text-muted-foreground"}`}
        >
          {workAutoSummarize ? t("settings.thinkingOn") : t("settings.thinkingOff")}
        </button>
        <span className="text-[10px] text-muted-foreground">
          {t("settings.workAutoSummarizeHint")}
        </span>
      </div>
      {/* 临时会话(免记忆):开启后本次会话完全不读写记忆(ChatGPT Memory 临时对话) */}
      <div className="flex items-center gap-2">
        <label className="text-xs text-muted-foreground w-28">{t("settings.workTempMode")}:</label>
        <button
          onClick={() => useChatStore.getState().setWorkTempMode(!workTempMode)}
          className={`px-3 py-1 text-xs rounded border transition-colors ${workTempMode ? "bg-primary/20 border-primary text-primary" : "border-input bg-background text-muted-foreground"}`}
        >
          {workTempMode ? t("settings.thinkingOn") : t("settings.thinkingOff")}
        </button>
        <span className="text-[10px] text-muted-foreground">{t("settings.workTempModeHint")}</span>
      </div>
      {/* 停止字符串(酒馆 Stopping Strings):生成到这些串时提前终止;每行一个 */}
      <div>
        <label className="text-xs text-muted-foreground block mb-0.5">
          {t("settings.stoppingStrings")}
        </label>
        <textarea
          value={stoppingDraft}
          onChange={(e) => setStoppingDraft(e.target.value)}
          onBlur={() => {
            void commitStoppingStrings();
          }}
          rows={2}
          placeholder={"每行一个停止串,如:\n</s>\n<|im_end|>"}
          className="w-full px-2 py-1.5 text-xs bg-background border border-input rounded resize-none"
        />
        <span className="text-[10px] text-muted-foreground">
          {t("settings.stoppingStringsHint")}
        </span>
      </div>
    </div>
  );
}
