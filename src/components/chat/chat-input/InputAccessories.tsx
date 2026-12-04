import { useT } from "@/lib/i18n";
import { countTokens } from "@/lib/token-counter";
import { SLASH_COMMANDS } from "@/plugin/commands";
import type { ModelConfig, Skill } from "@/types";

export interface InputAccessoriesProps {
  input: string;
  setInput: (value: string) => void;
  textareaRef: { current: HTMLTextAreaElement | null };
  ragEnabled: boolean;
  activeBaseId: string | null | undefined;
  ragMode: "bm25" | "vector" | "hybrid";
  setRagMode: (mode: "bm25" | "vector" | "hybrid") => void;
  ragRerankEnabled: boolean;
  setRagRerankEnabled: (enabled: boolean) => void;
  isLite: boolean;
  showCompare: boolean;
  models: ModelConfig[];
  model: ModelConfig | undefined;
  activeModel: string;
  compareModels: string[];
  toggleCompare: (name: string) => void;
  compareList: ModelConfig[];
  visibleSkills: Skill[];
  skill: Skill | null;
  setSkill: (value: Skill | null) => void;
  showSkills: boolean;
  setShowSkills: (value: boolean) => void;
}

/** 输入框下方的辅助行：命令提示、token 估算、RAG 选项、对比模型、技能选择器。 */
export function InputAccessories({
  input,
  setInput,
  textareaRef,
  ragEnabled,
  activeBaseId,
  ragMode,
  setRagMode,
  ragRerankEnabled,
  setRagRerankEnabled,
  isLite,
  showCompare,
  models,
  model,
  activeModel,
  compareModels,
  toggleCompare,
  compareList,
  visibleSkills,
  skill,
  setSkill,
  showSkills,
  setShowSkills,
}: InputAccessoriesProps) {
  const t = useT();

  return (
    <>
      {/* Slash command hints */}
      {input.startsWith("/") && (
        <div className="max-w-3xl mx-auto mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("chat.commands")}</span>
          {SLASH_COMMANDS.map((c) => (
            <button
              key={c.cmd}
              onClick={() => {
                setInput("/" + c.cmd + " ");
                textareaRef.current?.focus();
              }}
              className="px-2 py-0.5 rounded border border-input bg-background text-muted-foreground hover:text-foreground hover:border-primary/50"
              title={c.description}
            >
              /{c.cmd}
            </button>
          ))}
        </div>
      )}

      {/* Input token estimation (Chatbox style) */}
      {!input.startsWith("/") && input.trim() && (
        <div className="max-w-3xl mx-auto mt-1 text-right text-[10px] text-muted-foreground">
          ~{countTokens(input)} tokens
        </div>
      )}

      {/* RAG 检索选项(双模式分流 + rerank 重排) */}
      {ragEnabled && activeBaseId && (
        <div className="max-w-3xl mx-auto mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("chat.ragMode")}</span>
          {(["hybrid", "bm25", "vector"] as const).map((m) => (
            <button
              key={m}
              onClick={() => setRagMode(m)}
              className={`px-2 py-0.5 rounded border transition-colors ${
                ragMode === m
                  ? "bg-primary/20 border-primary text-primary"
                  : "border-input bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              {m === "hybrid"
                ? t("chat.ragModeHybrid")
                : m === "bm25"
                  ? "BM25"
                  : t("chat.ragModeVector")}
            </button>
          ))}
          <label
            className="flex items-center gap-1 text-[11px] text-muted-foreground cursor-pointer"
            title={t("chat.ragRerankHint")}
          >
            <input
              type="checkbox"
              checked={ragRerankEnabled}
              onChange={(e) => setRagRerankEnabled(e.target.checked)}
              className="accent-[#1A6FB5]"
            />
            {t("chat.ragRerank")}
          </label>
        </div>
      )}

      {/* Compare (一问多答) model picker */}
      {!isLite && showCompare && models.length > 1 && (
        <div className="max-w-3xl mx-auto mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("chat.compare")}</span>
          <span className="px-2 py-0.5 rounded bg-primary/20 border border-primary text-primary">
            {model?.name || activeModel}
            {t("chat.primary")}
          </span>
          {models
            .filter((m) => m.name !== activeModel)
            .map((m) => {
              const on = compareModels.includes(m.name);
              return (
                <button
                  key={m.name}
                  onClick={() => toggleCompare(m.name)}
                  className={`px-2 py-0.5 rounded border transition-colors ${
                    on
                      ? "bg-primary/20 border-primary text-primary"
                      : "border-input bg-background text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {on ? "☑" : "☐"} {m.name}
                </button>
              );
            })}
          {compareModels.length > 0 && (
            <span className="text-muted-foreground ml-1">
              {t("chat.compareCount", { n: 1 + compareList.length })}
            </span>
          )}
        </div>
      )}

      {/* Skill picker（对话模式只列 lite_enabled 技能，列表为空时整个选择器消失） */}
      {showSkills && visibleSkills.length > 0 && (
        <div className="max-w-3xl mx-auto mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">{t("chat.skillsLabel")}</span>
          {visibleSkills.map((s) => (
            <button
              key={s.id}
              onClick={() => {
                setSkill(s);
                setShowSkills(false);
              }}
              className={`px-2 py-0.5 rounded border transition-colors ${
                skill?.id === s.id
                  ? "bg-primary/20 border-primary text-primary"
                  : "border-input bg-background text-muted-foreground hover:text-foreground"
              }`}
              title={s.description || s.systemPrompt}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
