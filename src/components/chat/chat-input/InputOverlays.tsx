import type { MutableRefObject } from "react";
import { Sparkles, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { RagResult } from "@/lib/tauri";
import type { PromptChain } from "@/lib/prompt-chain";
import type { Message, Skill, ModelWrapper } from "@/types";
import { AtMentionMenu, type MentionSelection, type AtMentionMenuHandle } from "../AtMentionMenu";

export interface InputOverlaysProps {
  skill: Skill | null;
  setSkill: (value: Skill | null) => void;
  isLite: boolean;
  quoted: Message | null | undefined;
  onClearQuote: (() => void) | undefined;
  mentionQuery: string | null;
  mentionRef: MutableRefObject<AtMentionMenuHandle | null>;
  mentionHighlight: number;
  setMentionHighlight: (value: number) => void;
  handleMentionSelect: (sel: MentionSelection) => void;
  visibleSkills: Skill[];
  chainPick: PromptChain[] | null;
  chainRunning: boolean;
  input: string;
  handleRunChain: (chain: PromptChain) => Promise<void>;
  wrapperPick: boolean;
  modelWrappers: ModelWrapper[];
  applyWrapper: (wrapper: ModelWrapper) => void;
  lastSources: RagResult[];
  setLastSources: (value: RagResult[]) => void;
  toolStatus: { server: string; tool: string; stage: string } | null;
}

/** 输入框上方的浮层：技能/引用预览、@ 菜单、prompt 链、包装器、来源卡、工具阶段。 */
export function InputOverlays({
  skill,
  setSkill,
  isLite,
  quoted,
  onClearQuote,
  mentionQuery,
  mentionRef,
  mentionHighlight,
  setMentionHighlight,
  handleMentionSelect,
  visibleSkills,
  chainPick,
  chainRunning,
  input,
  handleRunChain,
  wrapperPick,
  modelWrappers,
  applyWrapper,
  lastSources,
  setLastSources,
  toolStatus,
}: InputOverlaysProps) {
  const t = useT();

  return (
    <>
      {/* Pending skill preview (injects system prompt on send) */}
      {skill && (!isLite || skill.lite_enabled === true) && (
        <div className="mb-1.5 flex items-center gap-2 px-2 py-1.5 rounded-md border border-primary/30 bg-primary/5 text-xs">
          <Sparkles className="w-3 h-3 text-primary shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-[10px] text-primary mb-0.5">
              {t("chat.skillPreview", { name: skill.name })}
              {skill.model ? ` · ${skill.model}` : ""}
            </div>
            <div className="text-muted-foreground truncate">
              {skill.description || t("chat.skillNoDesc")}
            </div>
          </div>
          <button
            onClick={() => setSkill(null)}
            className="p-0.5 rounded hover:bg-muted text-muted-foreground shrink-0"
            title={t("settings.cancel")}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {/* Quoted message preview (Chatbox style) */}
      {quoted?.content && (
        <div className="mb-1.5 flex items-start gap-2 px-2 py-1.5 rounded-md border border-primary/30 bg-primary/5 text-xs">
          <span className="text-primary shrink-0 mt-0.5">❝</span>
          <div className="flex-1 min-w-0">
            <div className="text-[10px] text-primary mb-0.5">
              {t("chat.quoteBy", {
                who:
                  quoted.model ||
                  (quoted.role === "user" ? t("chat.quoteUser") : t("chat.quoteAI")),
              })}
            </div>
            <div className="text-muted-foreground line-clamp-2 whitespace-pre-wrap break-words">
              {quoted.content.slice(0, 200)}
              {quoted.content.length > 200 ? "…" : ""}
            </div>
          </div>
          <button
            onClick={onClearQuote}
            className="p-0.5 rounded hover:bg-muted text-muted-foreground shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {/* `@` 提及菜单(打字流内触发,技能/命令/知识库/最近会话) */}
      {mentionQuery !== null && (
        <AtMentionMenu
          ref={mentionRef}
          trigger={mentionQuery}
          highlight={mentionHighlight}
          onHighlightChange={setMentionHighlight}
          onSelect={handleMentionSelect}
          skillsOverride={visibleSkills}
        />
      )}
      {/* prompt 链选择器(`..` 触发,多步工作流) */}
      {chainPick && (
        <div className="absolute bottom-full mb-1 w-72 rounded-md border border-border bg-card shadow-lg z-20">
          <div className="px-2.5 py-1.5 text-[10px] text-muted-foreground border-b border-border">
            {t("chat.chainTitle")}
          </div>
          {chainPick.map((c) => (
            <button
              key={c.id}
              onClick={() => void handleRunChain(c)}
              disabled={chainRunning || !input.trim()}
              className="w-full px-2.5 py-1.5 text-left text-xs hover:bg-muted disabled:opacity-40"
            >
              <div className="font-medium text-foreground">{c.name}</div>
              <div className="text-[10px] text-muted-foreground truncate">{c.description}</div>
              <div className="text-[9px] text-primary mt-0.5">
                {t("chat.chainSteps", { n: c.steps.length })}
              </div>
            </button>
          ))}
        </div>
      )}
      {/* 模型包装器选择(模型+知识库+指令 打包预设) */}
      {wrapperPick && (
        <div className="absolute bottom-full mb-1 w-64 rounded-md border border-border bg-card shadow-lg z-20">
          <div className="px-2.5 py-1.5 text-[10px] text-muted-foreground border-b border-border">
            {t("chat.wrapperTitle")}
          </div>
          {modelWrappers.length === 0 && (
            <div className="px-2.5 py-2 text-[11px] text-muted-foreground">
              {t("chat.wrapperEmpty")}
            </div>
          )}
          {modelWrappers.map((w) => (
            <button
              key={w.id}
              onClick={() => applyWrapper(w)}
              className="w-full px-2.5 py-1.5 text-left text-xs hover:bg-muted"
            >
              <div className="font-medium text-foreground">{w.name}</div>
              <div className="text-[10px] text-muted-foreground truncate">
                {w.description || w.modelName}
              </div>
            </button>
          ))}
        </div>
      )}
      {/* RAG 来源卡(引用回链+摘录:点击可查原文文件) */}
      {lastSources.length > 0 && (
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 px-2 py-1.5 rounded-md border border-primary/20 bg-primary/5">
          <span className="text-[10px] text-primary shrink-0">{t("chat.sources")}</span>
          {lastSources.map((s, i) => (
            <span
              key={s.chunk_id}
              className="text-[10px] px-1.5 py-0.5 rounded bg-card border border-border text-muted-foreground max-w-[180px] truncate"
              title={`${s.file_name} — ${s.content.slice(0, 120)}`}
            >
              {i + 1}. {s.file_name}
            </span>
          ))}
          <button
            onClick={() => setLastSources([])}
            className="p-0.5 rounded hover:bg-muted text-muted-foreground shrink-0"
            title={t("settings.cancel")}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}
      {/* 工具调用阶段化状态:初始化→调用中→读取结果→完成 */}
      {toolStatus && (
        <div className="mb-1.5 flex items-center gap-2 px-2 py-1.5 rounded-md border border-primary/30 bg-primary/5 text-xs">
          <span className="inline-block w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin shrink-0" />
          <span className="text-primary">{toolStatus.stage}</span>
          <span className="text-[10px] text-muted-foreground truncate">
            {toolStatus.server}/{toolStatus.tool}
          </span>
        </div>
      )}
    </>
  );
}
