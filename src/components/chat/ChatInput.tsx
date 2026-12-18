import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import {
  Send,
  Square,
  RefreshCw,
  Database,
  Layers,
  FileText,
  Sparkles,
  Package,
} from "lucide-react";
import { showToast } from "@/components/ui/Toast";
import { useChatStore } from "@/stores/useChatStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useConversationStore } from "@/stores/useConversationStore";
import { useKnowledgeStore } from "@/stores/useKnowledgeStore";
import { useSkillStore } from "@/stores/useSkillStore";
import { type RagResult } from "@/lib/tauri";
import { useT } from "@/lib/i18n";
import { detectChainTrigger, detectMentionQuery } from "./input-triggers";
import { type MentionSelection, type AtMentionMenuHandle } from "./AtMentionMenu";
import { setCodeInsertHandler } from "@/lib/code-insert";
import { loadChains, type PromptChain } from "@/lib/prompt-chain";
import type { Message, Skill, ModelWrapper } from "@/types";
import { VoiceInputButton } from "@/components/voice";
import { useSendPipeline, useRunChain } from "./chat-input/useSendPipeline";
import { InputOverlays } from "./chat-input/InputOverlays";
import { InputAccessories } from "./chat-input/InputAccessories";

export { capabilitiesFor } from "./chat-input/capabilities";
export type { ChatCapabilities } from "./chat-input/capabilities";

interface Props {
  quoted?: Message | null;
  onClearQuote?: () => void;
}

export function ChatInput({ quoted, onClearQuote }: Props) {
  const [input, setInput] = useState("");
  const [ragEnabled, setRagEnabled] = useState(false);
  const [compareModels, setCompareModels] = useState<string[]>([]);
  const [showCompare, setShowCompare] = useState(false);
  // Pending skill: its systemPrompt is injected on send, and it may pin a model
  const [skill, setSkill] = useState<Skill | null>(null);
  const [showSkills, setShowSkills] = useState(false);
  // `@` 提及:触发时的搜索词 + 高亮(键盘导航受控)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionHighlight, setMentionHighlight] = useState(0);
  // @ 旧会话上下文(选择会话后追加进 systemPrompt,@ 引用自动压缩)
  const [convMentions, setConvMentions] = useState<{ id: string; name: string }[]>([]);
  // prompt 链:`..` 触发多步工作流选择器
  const [chainPick, setChainPick] = useState<PromptChain[] | null>(null);
  const [chainRunning, setChainRunning] = useState(false);
  // 工具调用阶段化状态(工具阶段状态):长工具调用时在输入区上方显示当前阶段
  const [toolStatus, setToolStatus] = useState<{
    server: string;
    tool: string;
    stage: string;
  } | null>(null);
  // RAG 来源卡(引用回链+摘录):发送时记录本次检索来源
  const [lastSources, setLastSources] = useState<RagResult[]>([]);
  // rerank 开关 + 检索模式(双模式分流:bm25/vector/hybrid)
  const [ragRerankEnabled, setRagRerankEnabled] = useState(false);
  const [ragMode, setRagMode] = useState<"bm25" | "vector" | "hybrid">("hybrid");
  // 模型包装器:选中的预设(模型+知识库+指令),发送时应用
  const [wrapperPick, setWrapperPick] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionRef = useRef<AtMentionMenuHandle>(null);
  // T-034: 发送门闩 —— 同步置位（在任何 await 之前），预处理期间拒绝第二次发送。
  // 用 ref 而不是 state：连续两次 Enter 在同一渲染周期内也能挡住（state 要等重渲染）。
  const sendingRef = useRef(false);
  // 预处理期间禁用输入（RAG/rerank/技能工具/斜杠命令）
  const [sending, setSending] = useState(false);
  // 对话子模式 = 轻量；「工作」= 全能力（子模式来自会话 store 的单一来源）
  const isLite = useConversationStore((s) => s.workSubMode === "chat");
  const isStreaming = useChatStore((s) => s.isStreaming);
  // 上下文压缩中：该会话禁止发送（store 侧也拒绝，这里是 UI 入口收口）
  const compressingConvIds = useChatStore((s) => s.compressingConvIds);
  const activeConvId = useConversationStore((s) => s.activeId);
  const isCompressing = !!activeConvId && compressingConvIds.includes(activeConvId);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const cancelGeneration = useChatStore((s) => s.cancelGeneration);
  const regenerate = useChatStore((s) => s.regenerate);
  const t = useT();
  const models = useSettingsStore((s) => s.models);
  const activeModel = useSettingsStore((s) => s.activeModel);
  const modelWrappers = useSettingsStore((s) => s.modelWrappers);
  const skills = useSkillStore((s) => s.skills);
  // 对话子模式只允许显式勾选「对话可用」的技能；其余列表与选择器一律用这份过滤结果
  const visibleSkills = useMemo(
    () => (isLite ? skills.filter((s) => s.lite_enabled === true) : skills),
    [isLite, skills]
  );
  const activeBaseId = useKnowledgeStore((s) => s.activeBaseId);
  const setActiveKb = useKnowledgeStore((s) => s.setActive);

  const model = models.find((m) => m.name === activeModel);
  // Compare models = checked extra models (excluding the primary active one)
  const compareList = models.filter(
    (m) => m.name !== activeModel && compareModels.includes(m.name)
  );
  const ph = model ? t("chat.placeholderModel", { model: model.name }) : t("chat.noModel");

  // 代码块「插入到输入框」:MessageRenderer 通过模块级 handler 回调(保持渲染器纯组件)
  useEffect(() => {
    setCodeInsertHandler((code) => {
      setInput((p) => (p ? `${p}\n\n\`\`\`\n${code}\n\`\`\`` : `\`\`\`\n${code}\n\`\`\``));
      textareaRef.current?.focus();
    });
    return () => setCodeInsertHandler(null);
  }, []);

  const toggleCompare = (name: string) => {
    setCompareModels((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]
    );
  };

  const { handleSend } = useSendPipeline({
    input,
    isStreaming,
    isCompressing,
    model,
    compareList,
    models,
    skill,
    convMentions,
    quoted,
    onClearQuote,
    ragEnabled,
    ragRerankEnabled,
    ragMode,
    activeBaseId,
    isLite,
    t,
    sendMessage,
    textareaRef,
    sendingRef,
    setInput,
    setSending,
    setToolStatus,
    setLastSources,
    setSkill,
    setConvMentions,
  });
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // @ 菜单键盘导航:↑↓ 移动,Enter 选中,Esc 关闭
      if (mentionQuery !== null) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setMentionHighlight((h) => h + 1);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setMentionHighlight((h) => Math.max(0, h - 1));
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setMentionQuery(null);
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          // 菜单打开时 Enter = 确认高亮项
          mentionRef.current?.selectHighlighted();
          return;
        }
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend, mentionQuery]
  );

  /** @ 菜单选中:技能/命令注入 systemPrompt;知识库切换 activeBaseId;会话加入引用 */
  const handleMentionSelect = useCallback(
    (sel: MentionSelection) => {
      if (sel.kind === "skill") {
        const s = skills.find((x) => x.id === sel.id);
        // 菜单在 lite 下已过滤；这里再兜一层，防止状态残留让非 lite 技能漏过
        if (s && isLite && s.lite_enabled !== true) {
          showToast("info", t("chat.skillLiteUnsupported"));
        } else if (s) {
          setSkill(s);
        }
      } else if (sel.kind === "command") {
        // /命令 直接填入输入框
        setInput((p) => p.replace(/@\S*$/, "") + `/${sel.id} `);
      } else if (sel.kind === "knowledge") {
        setActiveKb(sel.id);
        setRagEnabled(true);
      } else if (sel.kind === "conversation") {
        // @ 旧会话引用:发送时自动压缩注入上下文
        setConvMentions((p) =>
          p.some((x) => x.id === sel.id) ? p : [...p, { id: sel.id, name: sel.name }]
        );
      }
      // 选中后移除 @ 触发词(保留其他输入)
      setInput((p) => p.replace(/@\S*\s*$/, " "));
      setMentionQuery(null);
      setMentionHighlight(0);
      textareaRef.current?.focus();
    },
    [skills, setActiveKb, isLite, t]
  );

  /** 输入变化:检测 @ 触发菜单 + `..` 触发 prompt 链（判定逻辑在 ./input-triggers.ts） */
  const handleInputChange = useCallback((v: string) => {
    const chain = detectChainTrigger(v);
    if (chain.triggered) {
      setInput(chain.stripped);
      setChainPick(loadChains());
      setMentionQuery(null);
      return;
    }
    setInput(v);
    const q = detectMentionQuery(v);
    if (q !== null) {
      setMentionQuery(q);
      setMentionHighlight(0);
    } else {
      setMentionQuery(null);
    }
  }, []);

  /** 模型包装器选中:切模型 + 切知识库 + 注入指令(下一轮发送生效) */
  const applyWrapper = useCallback(
    (w: ModelWrapper) => {
      useSettingsStore.getState().setActiveModel(w.modelName);
      if (w.kbId) {
        setActiveKb(w.kbId);
        setRagEnabled(true);
      }
      setWrapperPick(false);
      textareaRef.current?.focus();
    },
    [setActiveKb]
  );
  const { handleRunChain } = useRunChain({
    input,
    model,
    sendMessage,
    sendingRef,
    setSending,
    setInput,
    setChainPick,
    setChainRunning,
  });
  const handleInput = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 120) + "px";
  }, []);

  /** 语音转写文本按光标位置插入（不覆盖已有输入），并把光标移到插入内容之后。 */
  const handleVoiceTranscribed = useCallback((text: string) => {
    const el = textareaRef.current;
    if (!el) {
      setInput((prev) => prev + text);
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    setInput((prev) => prev.slice(0, start) + text + prev.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + text.length;
      el.setSelectionRange(pos, pos);
    });
  }, []);

  return (
    <div className="border-t border-border p-3">
      <div className="max-w-3xl mx-auto flex gap-2 items-end">
        <div className="flex-1 relative">
          <InputOverlays
            skill={skill}
            setSkill={setSkill}
            isLite={isLite}
            quoted={quoted}
            onClearQuote={onClearQuote}
            mentionQuery={mentionQuery}
            mentionRef={mentionRef}
            mentionHighlight={mentionHighlight}
            setMentionHighlight={setMentionHighlight}
            handleMentionSelect={handleMentionSelect}
            visibleSkills={visibleSkills}
            chainPick={chainPick}
            chainRunning={chainRunning}
            input={input}
            handleRunChain={handleRunChain}
            wrapperPick={wrapperPick}
            modelWrappers={modelWrappers}
            applyWrapper={applyWrapper}
            lastSources={lastSources}
            setLastSources={setLastSources}
            toolStatus={toolStatus}
          />
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onInput={handleInput}
            placeholder={ph}
            rows={1}
            disabled={!model || isStreaming || isCompressing || sending}
            className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
          />
        </div>

        <div className="flex gap-1 shrink-0">
          {isStreaming ? (
            <button
              onClick={() => cancelGeneration()}
              className="p-2 rounded-md bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors"
              title={t("chat.stopTitle")}
            >
              <Square className="w-4 h-4" />
            </button>
          ) : (
            <>
              {!isLite && (
                <button
                  onClick={() => setShowCompare(!showCompare)}
                  disabled={models.length < 2}
                  className={`p-2 rounded-md border transition-colors disabled:opacity-30 ${
                    compareModels.length > 0
                      ? "bg-primary/20 border-primary text-primary"
                      : "border-input bg-background text-muted-foreground hover:text-foreground"
                  }`}
                  title={
                    compareModels.length > 0
                      ? t("chat.compareCount", { n: 1 + compareList.length })
                      : t("chat.compareTitle")
                  }
                >
                  <Layers className="w-4 h-4" />
                </button>
              )}
              <button
                onClick={() => setRagEnabled(!ragEnabled)}
                disabled={!activeBaseId}
                className={`p-2 rounded-md border transition-colors disabled:opacity-30 ${
                  ragEnabled
                    ? "bg-primary/20 border-primary text-primary"
                    : "border-input bg-background text-muted-foreground hover:text-foreground"
                }`}
                title={
                  activeBaseId
                    ? ragEnabled
                      ? t("chat.ragOn")
                      : t("chat.ragOff")
                    : t("chat.ragNoKB")
                }
              >
                <Database className="w-4 h-4" />
              </button>
              <button
                onClick={() => setShowSkills(!showSkills)}
                disabled={visibleSkills.length === 0}
                className={`p-2 rounded-md border transition-colors disabled:opacity-30 ${
                  skill && (!isLite || skill.lite_enabled === true)
                    ? "bg-primary/20 border-primary text-primary"
                    : "border-input bg-background text-muted-foreground hover:text-foreground"
                }`}
                title={skill ? t("chat.skillPick") : t("chat.skillPick")}
              >
                <Sparkles className="w-4 h-4" />
              </button>
              {!isLite && (
                <button
                  onClick={() => setWrapperPick(!wrapperPick)}
                  disabled={modelWrappers.length === 0}
                  className={`p-2 rounded-md border transition-colors disabled:opacity-30 ${
                    wrapperPick
                      ? "bg-primary/20 border-primary text-primary"
                      : "border-input bg-background text-muted-foreground hover:text-foreground"
                  }`}
                  title={t("chat.wrapper")}
                >
                  <Package className="w-4 h-4" />
                </button>
              )}
              <button
                onClick={() => useChatStore.getState().compressContext()}
                disabled={!model || isCompressing}
                className="p-2 rounded-md border border-input bg-background text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                title={t("chat.compress")}
              >
                <FileText className="w-4 h-4" />
              </button>
              <button
                onClick={() => regenerate()}
                disabled={!model || isCompressing}
                className="p-2 rounded-md border border-input bg-background text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                title={t("chat.regenerate")}
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <VoiceInputButton
                onTranscribed={handleVoiceTranscribed}
                disabled={!model || isCompressing || sending}
              />
              <button
                onClick={handleSend}
                disabled={!input.trim() || !model || isCompressing || sending}
                className="p-2 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
                title={t("chat.sendTitle")}
              >
                <Send className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </div>

      <InputAccessories
        input={input}
        setInput={setInput}
        textareaRef={textareaRef}
        ragEnabled={ragEnabled}
        activeBaseId={activeBaseId}
        ragMode={ragMode}
        setRagMode={setRagMode}
        ragRerankEnabled={ragRerankEnabled}
        setRagRerankEnabled={setRagRerankEnabled}
        isLite={isLite}
        showCompare={showCompare}
        models={models}
        model={model}
        activeModel={activeModel}
        compareModels={compareModels}
        toggleCompare={toggleCompare}
        compareList={compareList}
        visibleSkills={visibleSkills}
        skill={skill}
        setSkill={setSkill}
        showSkills={showSkills}
        setShowSkills={setShowSkills}
      />
    </div>
  );
}

// runMcpStep 已移到 ./mcp-step.ts（它与组件状态无关，是文件末尾的顶层函数）
