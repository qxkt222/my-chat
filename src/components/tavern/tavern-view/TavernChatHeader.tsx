import { convertFileSrc } from "@tauri-apps/api/core";
import { Languages, NotebookPen, RefreshCw, BookOpen, Eye, Share2 } from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useT } from "@/lib/i18n";
import type { CharacterCard, ModelConfig, TavernConversation } from "@/types";

export interface TavernChatHeaderProps {
  active: TavernConversation;
  activeCard: CharacterCard | null | undefined;
  charStore: ReturnType<typeof useCharacterStore.getState>;
  tavern: ReturnType<typeof useTavernStore.getState>;
  settings: ReturnType<typeof useSettingsStore.getState>;
  models: ModelConfig[];
  model: ModelConfig | undefined;
  showGraph: boolean;
  setShowGraph: (value: boolean) => void;
  showMemPanel: boolean;
  setShowMemPanel: (value: boolean) => void;
  setShowLorePicker: (value: boolean) => void;
  setShowContext: (value: boolean) => void;
}

/** 会话信息条:角色头像+名 + Persona/模型/采样器/世界书 + 记忆/图谱入口。 */
export function TavernChatHeader({
  active,
  activeCard,
  charStore,
  tavern,
  settings,
  models,
  model,
  showGraph,
  setShowGraph,
  showMemPanel,
  setShowMemPanel,
  setShowLorePicker,
  setShowContext,
}: TavernChatHeaderProps) {
  const t = useT();

  return (
    <div className="flex items-center gap-2 px-4 py-2 border-b border-border bg-muted/30 shrink-0">
      {activeCard?.avatarPath && (
        <img
          src={convertFileSrc(activeCard.avatarPath)}
          alt={active.character_name}
          className="w-6 h-6 rounded-full object-cover"
        />
      )}
      <span className="text-sm font-semibold">{active.character_name}</span>
      {activeCard?.description && (
        <span className="text-[10px] text-muted-foreground truncate max-w-[240px]">
          {activeCard.description}
        </span>
      )}
      <div className="flex-1" />
      {/* 群聊:当前发言角色 + 自动回应开关 */}
      {(active.groupCharIds?.length || 0) >= 2 && (
        <>
          <select
            value={active.activeCharId || ""}
            onChange={(e) => tavern.setGroupActiveChar(active.id, e.target.value)}
            className="px-1.5 py-0.5 text-[11px] bg-background border border-input rounded max-w-[110px]"
            title={t("tavern.groupActiveChar")}
          >
            {charStore.characters
              .filter((c) => active.groupCharIds?.includes(c.id))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          <label
            className="flex items-center gap-1 text-[10px] text-muted-foreground whitespace-nowrap"
            title={t("tavern.groupAutoHint")}
          >
            <input
              type="checkbox"
              checked={!!active.autoRespond}
              onChange={(e) => tavern.setAutoRespond(active.id, e.target.checked)}
              className="accent-[#1A6FB5]"
            />
            {t("tavern.groupAuto")}
          </label>
          {/* 群聊说话队列:自动模式下显示当前轮到谁 */}
          {!!active.autoRespond && active.groupCharIds && (
            <span
              className="text-[10px] text-primary whitespace-nowrap"
              title="群聊说话队列:自动模式按角色顺序轮转"
            >
              队列:
              {(() => {
                const idx = active.queueIndex ?? 0;
                const qc = active.groupCharIds[idx % active.groupCharIds.length];
                return charStore.characters.find((c) => c.id === qc)?.name || "?";
              })()}
            </span>
          )}
        </>
      )}
      {/* 自动记忆(酒馆 Summarize):历史超阈值自动总结保记忆 */}
      <label
        className="flex items-center gap-1 text-[10px] text-muted-foreground whitespace-nowrap"
        title={t("tavern.autoSummarizeHint")}
      >
        <NotebookPen className="w-3 h-3 text-primary" />
        <input
          type="checkbox"
          checked={tavern.autoSummarize}
          onChange={(e) => tavern.setAutoSummarize(e.target.checked)}
          className="accent-[#1A6FB5]"
        />
        {t("tavern.autoSummarize")}
      </label>
      {/* 自动滑卡(Auto-Swipe):回复太短自动换一版 */}
      <label
        className="flex items-center gap-1 text-[10px] text-muted-foreground whitespace-nowrap"
        title="回复过短时自动生成新版本(酒馆 Auto-Swipe)"
      >
        <RefreshCw className="w-3 h-3 text-primary" />
        <input
          type="checkbox"
          checked={tavern.autoSwipe}
          onChange={(e) => tavern.setAutoSwipe(e.target.checked)}
          className="accent-[#1A6FB5]"
        />
        自动滑卡
      </label>
      {/* 内置翻译:目标语言 + 自动翻译开关(AI 回复自动出译文) */}
      <label
        className="flex items-center gap-1 text-[10px] text-muted-foreground whitespace-nowrap"
        title={t("tavern.autoTranslateHint")}
      >
        <Languages className="w-3 h-3 text-primary" />
        <select
          value={tavern.translateTargetLang}
          onChange={(e) => tavern.setTranslateTargetLang(e.target.value)}
          className="px-1.5 py-0.5 text-[11px] bg-background border border-input rounded max-w-[100px]"
          title={t("tavern.targetLang")}
        >
          {["中文", "English", "日本語", "한국어", "Français", "Deutsch", "Русский"].map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
        <input
          type="checkbox"
          checked={tavern.autoTranslate}
          onChange={(e) => tavern.setAutoTranslate(e.target.checked)}
          className="accent-[#1A6FB5]"
        />
        {t("tavern.autoTranslate")}
      </label>
      {/* Persona 切换(会话级,{{user}} 宏跟随) */}
      <select
        value={active.persona_id || ""}
        onChange={(e) => tavern.setPersona(active.id, e.target.value || null)}
        className="px-1.5 py-0.5 text-[11px] bg-background border border-input rounded max-w-[120px]"
        title={t("persona.activate")}
      >
        <option value="">{t("tavern.noPersona")}</option>
        {charStore.personas.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {/* 模型选择(会话级,共用工作模式模型配置;不被全局 activeModel 绑死) */}
      <select
        value={active.model_name || ""}
        onChange={(e) => tavern.setModel(active.id, e.target.value || "")}
        className="px-1.5 py-0.5 text-[11px] bg-background border border-input rounded max-w-[150px]"
        title={t("tavern.model")}
      >
        <option value="">{t("tavern.modelGlobal", { name: model?.name || t("no.model") })}</option>
        {models.map((m) => (
          <option key={m.name} value={m.name}>
            {m.name}
          </option>
        ))}
      </select>
      {/* 采样器预设(会话级,酒馆 API 响应配置) */}
      <select
        value={active.samplerPresetId || ""}
        onChange={(e) => tavern.setSamplerPreset(active.id, e.target.value || null)}
        className="px-1.5 py-0.5 text-[11px] bg-background border border-input rounded max-w-[140px]"
        title={t("tavern.sampler")}
      >
        <option value="">{t("tavern.samplerDefault")}</option>
        {settings.samplerPresets.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {/* 会话级世界书(聊天级绑定,多选) */}
      <button
        onClick={() => setShowLorePicker(true)}
        title={t("tavern.lorebooks")}
        className={`p-1 rounded border flex items-center gap-0.5 text-[11px] ${(active.lorebookIds?.length || 0) > 0 ? "border-primary text-primary bg-primary/10" : "border-input text-muted-foreground hover:text-foreground"}`}
      >
        <BookOpen className="w-3 h-3" /> {active.lorebookIds?.length || 0}
      </button>
      {/* 上下文查看器(25):生成前看 prompt 拼装预览 */}
      <button
        onClick={() => setShowContext(true)}
        title={t("context.title")}
        className="p-1 rounded border border-input text-muted-foreground hover:text-foreground"
      >
        <Eye className="w-3 h-3" />
      </button>
      {/* 记忆图谱(33):人物/地点/话题关系图(B 树形连线,点击跳转消息) */}
      <button
        onClick={() => setShowGraph(!showGraph)}
        title={t("graph.title")}
        className={`p-1 rounded border flex items-center gap-0.5 text-[11px] ${
          showGraph
            ? "border-primary text-primary bg-primary/10"
            : "border-input text-muted-foreground hover:text-foreground"
        }`}
      >
        <Share2 className="w-3 h-3" />
      </button>
      {/* 双记忆槽 + 钉住 + 软重置:作者注(靠近生成处)/ 钉住(常驻)/ Chat Break */}
      <button
        onClick={() => setShowMemPanel(!showMemPanel)}
        title={t("tavern.memPanel")}
        className={`p-1 rounded border flex items-center gap-0.5 text-[11px] ${
          showMemPanel || active.note?.trim() || active.pinned?.trim()
            ? "border-primary text-primary bg-primary/10"
            : "border-input text-muted-foreground hover:text-foreground"
        }`}
      >
        <NotebookPen className="w-3 h-3" />
      </button>
    </div>
  );
}
