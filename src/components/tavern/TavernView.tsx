import { useEffect, useMemo, useRef, useState } from "react";
import { type VirtuosoHandle } from "react-virtuoso";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Users, Send, Square, UserRound } from "lucide-react";
import { useCharacterStore } from "@/stores/useCharacterStore";
import { useTavernStore } from "@/stores/useTavernStore";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { SimulationView } from "@/components/simulation/SimulationView";
import { ContextViewer } from "@/components/tavern/ContextViewer";
import { QuickReplyBar } from "@/components/chat/QuickReplyBar";
import { MemoryGraphPanel } from "@/components/tavern/MemoryGraphPanel";
import { extractGraph } from "@/lib/memory-graph";
import { lastAssistantIndex } from "@/lib/message-selectors";
import { filterCharacters, groupConversationsByCharacter } from "./selectors";
import { useT } from "@/lib/i18n";
import { useEscapeClose } from "@/hooks/useEscapeClose";
import { detectEmotion, emotionImagePath, emotionImageExists } from "@/lib/emotion";
import { showToast } from "@/components/ui/Toast";
import { askPrompt } from "@/components/ui/ConfirmDialog";
import type { CharacterBook, Message } from "@/types";
import { TavernSidebar } from "./tavern-view/TavernSidebar";
import { TavernChatHeader } from "./tavern-view/TavernChatHeader";
import { TavernMemoryPanel } from "./tavern-view/TavernMemoryPanel";
import { TavernPickDialogs } from "./tavern-view/TavernPickDialogs";
import { TavernMessageList } from "./tavern-view/TavernMessageList";

interface Props {
  onOpenSettings: () => void;
}

/**
 * 酒馆模式(TavernView):独立角色扮演界面,与工作模式会话完全隔离。
 * 左栏 = 角色卡列表 + Persona + RP 会话(按角色分组);右区 = 沉浸聊天。
 */
export function TavernView({ onOpenSettings }: Props) {
  const t = useT();
  const charStore = useCharacterStore();
  const tavern = useTavernStore();
  const models = useSettingsStore((s) => s.models);
  const activeModel = useSettingsStore((s) => s.activeModel);
  const settings = useSettingsStore();
  // 酒馆子模式:角色扮演 / 推演(持久化)
  const subMode = useAppModeStore((s) => s.tavernSubMode);
  const setSubMode = useAppModeStore((s) => s.setTavernSubMode);
  const [search, setSearch] = useState("");
  const [convSearch, setConvSearch] = useState("");
  const [input, setInput] = useState("");
  const [showLorePicker, setShowLorePicker] = useState(false);
  const [showGroupPicker, setShowGroupPicker] = useState(false);
  const [showMemPanel, setShowMemPanel] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [showGraph, setShowGraph] = useState(false);
  const [groupSel, setGroupSel] = useState<string[]>([]);
  const [varKey, setVarKey] = useState("");
  const [varVal, setVarVal] = useState("");
  const [attName, setAttName] = useState("");
  const [attContent, setAttContent] = useState("");
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const msgRefs = useRef<Record<string, HTMLElement | null>>({});
  /** 表情图文件不存在的消息 id 集合(破图回退角色头像) */
  const [brokenEmo, setBrokenEmo] = useState<Set<string>>(new Set());

  // 启动加载 tavern 会话(角色卡已在 App 启动加载)
  // 依赖必须是稳定的动作引用:整店对象 `tavern` 每次 set 都是新引用,
  // 依赖它会让 effect 随重渲染无限重跑(见 store 内的 load 幂等守卫)。
  const loadTavern = useTavernStore((s) => s.load);
  useEffect(() => {
    void loadTavern();
  }, [loadTavern]);

  // 群聊/世界书选择弹层 Escape 关闭(此前只能点遮罩或保存按钮)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showGroupPicker) setShowGroupPicker(false);
      if (showLorePicker) setShowLorePicker(false);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [showGroupPicker, showLorePicker]);

  // 派生计算抽到 ./selectors.ts（纯函数 + 测试）
  const cards = useMemo(
    () => filterCharacters(charStore.characters, search),
    [charStore.characters, search]
  );

  const convsByChar = useMemo(
    () => groupConversationsByCharacter(tavern.conversations),
    [tavern.conversations]
  );

  // 直接用状态派生(而不是调 store 的动作),React Compiler 才能跟踪引用来源
  const activeId = tavern.activeId;
  const active = tavern.conversations.find((c) => c.id === activeId);
  const activeCard = active ? charStore.characters.find((c) => c.id === active.character_id) : null;
  const activePersona = active
    ? charStore.personas.find((p) => p.id === active.persona_id) || null
    : null;
  const model = models.find((m) => m.name === activeModel);

  // 最后一条 assistant 的下标(审计 SRC-03):渲染前算一次 O(n),
  // 替代 map 内每行 `messages.slice(mi + 1).every(...)` 的 O(n²)。
  const lastAssistantIdx = active ? lastAssistantIndex(active.messages) : -1;
  // 用选择器取「消息条数」这个稳定原始值:避免从 find 结果派生后作为 memo 依赖
  // (React Compiler 会认为 find 返回的对象可能被后续修改,拒绝保留手写 memo)
  const activeMsgCount = useTavernStore(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.messages.length ?? 0
  );

  // 上下文查看器 / 记忆图谱的派生数据用 useMemo 包起来(审计 SRC-03):
  // 此前 lorebook 数组在 JSX 里新建、extractGraph 在渲染期跑,流式每帧都重算。
  // 只在打开上下文面板时才解析 Persona 回退(getActivePersona 有副作用成本,
  // 且未打开面板时这个值没人用)
  const personaForContext = showContext
    ? activePersona || charStore.getActivePersona() || null
    : activePersona;
  // 世界书 id 的合并结果以「拼接后的字符串」作缓存键:流式期间 join 出的字符串
  // 不变 → useMemo 不重算(审计 SRC-03 建议的 lorebookIds.join() 形式)。
  const lorebookIdsKey = [
    ...charStore.enabledLorebookIds,
    ...(personaForContext?.lorebookIds ?? []),
    ...(active?.lorebookIds ?? []),
    ...(activeCard?.lorebookIds ?? []),
  ].join("|");
  const mergedLorebookIds = useMemo(
    () => (lorebookIdsKey ? lorebookIdsKey.split("|") : []),
    [lorebookIdsKey]
  );
  const contextLorebooks = useMemo(() => {
    const card = charStore.characters.find((c) => c.id === activeId) ?? null;
    return [
      charStore.globalLorebook,
      card?.character_book,
      ...mergedLorebookIds.map((id) => charStore.lorebooks[id]),
    ].filter((b): b is CharacterBook => !!b);
  }, [
    activeId,
    mergedLorebookIds,
    charStore.globalLorebook,
    charStore.lorebooks,
    charStore.characters,
  ]);

  // 记忆图谱:只在面板打开时计算;消息条数变化才重算(流式内容增长不重跑)
  const graph = useMemo(() => {
    if (!showGraph || !activeId) return null;
    // 用 getState 读当前快照:避免把 active 放进依赖(它每 token 换新对象)
    const cur = useTavernStore.getState().getActive();
    if (!cur) return null;
    const card = charStore.characters.find((c) => c.id === cur.character_id);
    return extractGraph(
      cur.messages.map((m) => ({ id: m.id, role: m.role, content: m.content })),
      card?.character_book?.entries.map((e) => e.content).join("\n") || "",
      30
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 以 activeId/条数作变更键,避免每 token 重算
  }, [showGraph, activeId, activeMsgCount, charStore.characters]);

  // 记忆图谱 Esc 关闭:只在面板打开时入栈(未打开传 undefined),
  // 避免与设置弹窗/上下文查看器抢 Esc;关闭按钮与 Esc 共用同一状态出口。
  useEscapeClose(showGraph ? () => setShowGraph(false) : undefined);

  // 异步校验:检测到表情但文件不存在(如酒馆卡带 emotions 却没上传表情图)的消息,
  // 标记为回退角色头像——此前直接渲染 asset:// 不存在路径导致头像全破。
  // 依赖收窄(审计 SRC-04):不再依赖 active 对象(流式每 token 换新引用),
  // 只在切换会话 / 消息条数变化 / 角色卡变化 / 流式起止时重跑;
  // emotionImageExists 自身有进程内缓存,重复批次不会重复读盘。
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const broken = new Set<string>();
      const cur = useTavernStore.getState().getActive();
      if (!cur) {
        if (!cancelled) setBrokenEmo(new Set());
        return;
      }
      const chars = charStore.characters;
      const curCard = chars.find((c) => c.id === cur.character_id) ?? null;
      for (const m of cur.messages) {
        if (m.role !== "assistant") continue;
        const card =
          (cur.groupCharIds?.length || 0) >= 2 ? chars.find((c) => c.name === m.model) : curCard;
        if (!card) continue;
        const emo = detectEmotion(m.content, card);
        const emoPath = emo ? emotionImagePath(card, emo) : null;
        if (emoPath && !(await emotionImageExists(emoPath))) broken.add(m.id);
      }
      if (!cancelled) setBrokenEmo(broken);
    };
    void run();
    return () => {
      cancelled = true;
    };
    // 流式结束(isStreaming 翻转)再跑一次:最后一条消息的内容在这一刻才定型,
    // 条数不变,不能只靠 length。isStreaming 只在起止各变一次,不是每 token。
  }, [activeId, activeMsgCount, charStore.characters, tavern.isStreaming]);

  // 记忆图谱点击跳转:滚动到对应消息并高亮闪烁(此前 onJump 只关面板,跳转是假的)
  const jumpToMessage = (msgId: string) => {
    setShowGraph(false);
    const idx = active?.messages.findIndex((m) => m.id === msgId) ?? -1;
    if (idx < 0) return;
    const flash = (el: HTMLElement) => {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("bg-primary/10");
      setTimeout(() => el.classList.remove("bg-primary/10"), 1800);
    };
    const mounted = msgRefs.current[msgId];
    if (mounted) {
      flash(mounted);
      return;
    }
    // 虚拟化后目标行可能不在 DOM 中:先滚到该行,等它挂载后再高亮
    virtuosoRef.current?.scrollToIndex({ index: idx, align: "center", behavior: "smooth" });
    setTimeout(() => {
      const el = msgRefs.current[msgId];
      if (el) flash(el);
    }, 150);
  };

  // 消息编辑:弹输入框,改后落盘到 tavern/{id}.json
  // 初始值取当前版本(variants 是真源);store 负责把改动同步回 variants[variantIndex]
  const editMessage = async (msg: Message) => {
    if (!active) return;
    const current = msg.variants?.[msg.variantIndex ?? 0] ?? msg.content;
    const updated = await askPrompt(t("chat.edit"), current);
    if (updated === null || updated === current) return;
    await tavern.editMessage(msg.id, updated);
  };

  const startCharacter = async (charId: string) => {
    try {
      const conv = await tavern.createWithCharacter(charId);
      tavern.setActive(conv.id);
    } catch (e) {
      showToast("error", String(e));
    }
  };

  const handleSend = () => {
    const content = input.trim();
    if (!content || tavern.isStreaming) return;
    setInput("");
    void tavern.sendMessage(content);
  };

  const avatarOf = (path?: string) => (path ? convertFileSrc(path) : null);

  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      {/* 酒馆子模式切换条:角色扮演 / 推演(会话完全隔离,选择持久化) */}
      <div className="flex items-center gap-1 px-4 py-1.5 border-b border-border bg-muted/40 shrink-0">
        <Users className="w-3.5 h-3.5 text-primary mr-1" />
        <button
          onClick={() => setSubMode("rp")}
          className={`px-3 py-1 text-xs rounded-md transition-colors ${subMode === "rp" ? "bg-primary text-primary-foreground font-medium" : "text-muted-foreground hover:text-foreground"}`}
        >
          {t("appMode.tavernSub.rp")}
        </button>
        <button
          onClick={() => setSubMode("simulate")}
          className={`px-3 py-1 text-xs rounded-md transition-colors ${subMode === "simulate" ? "bg-primary text-primary-foreground font-medium" : "text-muted-foreground hover:text-foreground"}`}
        >
          {t("appMode.tavernSub.simulate")}
        </button>
      </div>
      {subMode === "simulate" ? (
        <SimulationView onOpenSettings={onOpenSettings} />
      ) : (
        <div className="flex flex-1 overflow-hidden">
          <TavernSidebar
            charStore={charStore}
            tavern={tavern}
            cards={cards}
            search={search}
            setSearch={setSearch}
            convSearch={convSearch}
            setConvSearch={setConvSearch}
            convsByChar={convsByChar}
            onOpenSettings={onOpenSettings}
            onStartCharacter={startCharacter}
            onNewGroup={() => {
              setGroupSel([]);
              setShowGroupPicker(true);
            }}
          />

          {/* ── 右区:RP 会话聊天 ── */}
          <main className="flex-1 flex flex-col overflow-hidden">
            {!active ? (
              <div className="flex-1 flex items-center justify-center text-center text-muted-foreground">
                <div>
                  <p className="text-lg mb-2">{t("tavern.welcome")}</p>
                  <p className="text-sm">{t("tavern.hint")}</p>
                </div>
              </div>
            ) : (
              <>
                <TavernChatHeader
                  active={active}
                  activeCard={activeCard}
                  charStore={charStore}
                  tavern={tavern}
                  settings={settings}
                  models={models}
                  model={model}
                  showGraph={showGraph}
                  setShowGraph={setShowGraph}
                  showMemPanel={showMemPanel}
                  setShowMemPanel={setShowMemPanel}
                  setShowLorePicker={setShowLorePicker}
                  setShowContext={setShowContext}
                />

                {showMemPanel && active && (
                  <TavernMemoryPanel
                    active={active}
                    tavern={tavern}
                    varKey={varKey}
                    setVarKey={setVarKey}
                    varVal={varVal}
                    setVarVal={setVarVal}
                    attName={attName}
                    setAttName={setAttName}
                    attContent={attContent}
                    setAttContent={setAttContent}
                  />
                )}

                <TavernMessageList
                  active={active}
                  activeCard={activeCard}
                  activePersona={activePersona}
                  charStore={charStore}
                  tavern={tavern}
                  lastAssistantIdx={lastAssistantIdx}
                  brokenEmo={brokenEmo}
                  virtuosoRef={virtuosoRef}
                  msgRefs={msgRefs}
                  avatarOf={avatarOf}
                  editMessage={editMessage}
                />

                {/* 输入区 */}
                <div className="border-t border-border p-3 shrink-0">
                  {/* Quick Reply 快捷按钮(30+32):掷骰/继续/加注 + 自定义 */}
                  <QuickReplyBar
                    input={input}
                    vars={{ char: active.character_name, user: activePersona?.name || "User" }}
                    disabled={tavern.isStreaming}
                    onSend={(text) => {
                      setInput(text);
                      void tavern.sendMessage(text);
                    }}
                  />
                  <div className="max-w-3xl mx-auto flex gap-2 items-end">
                    <textarea
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSend();
                        }
                      }}
                      rows={1}
                      placeholder={`${t("tavern.inputPlaceholder")} (Enter 发送)`}
                      className="flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring max-h-32"
                      style={{ height: "auto", minHeight: "38px" }}
                    />
                    {tavern.isStreaming ? (
                      <button
                        onClick={() => tavern.cancelGeneration()}
                        className="p-2 rounded-md bg-destructive text-destructive-foreground hover:bg-destructive/90 shrink-0"
                        title={t("chat.stop")}
                      >
                        <Square className="w-4 h-4" />
                      </button>
                    ) : (
                      <>
                        {/* 冒充回复(酒馆 Impersonate):以角色身份手动写一条,不走 AI */}
                        <button
                          onClick={() => {
                            const c = input.trim();
                            if (!c) return;
                            setInput("");
                            void tavern.impersonate(c);
                          }}
                          disabled={!input.trim()}
                          className="p-2 rounded-md border border-input text-muted-foreground hover:text-foreground hover:bg-muted shrink-0 disabled:opacity-40"
                          title={t("chat.impersonate")}
                        >
                          <UserRound className="w-4 h-4" />
                        </button>
                        <button
                          onClick={handleSend}
                          disabled={!input.trim() || !tavern.resolveModel(active)}
                          className="p-2 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 shrink-0 disabled:opacity-50"
                          title={t("chat.send")}
                        >
                          <Send className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </>
            )}
          </main>

          <TavernPickDialogs
            showGroupPicker={showGroupPicker}
            setShowGroupPicker={setShowGroupPicker}
            cards={cards}
            groupSel={groupSel}
            setGroupSel={setGroupSel}
            tavern={tavern}
            showLorePicker={showLorePicker}
            setShowLorePicker={setShowLorePicker}
            active={active}
            charStore={charStore}
          />

          {/* 上下文查看器(25):生成前看 prompt 拼装预览(三段式各段/token 占比)
              对齐真实发送:currentInput 传当前输入,世界书合并全部来源
              (全局启用 + Persona 绑定 + 会话绑定 + 角色卡绑定) */}
          {showContext && active && activeCard && (
            <ContextViewer
              card={activeCard}
              persona={personaForContext}
              preset={charStore.presets}
              lorebooks={contextLorebooks}
              recentMessages={active.messages}
              currentInput={input}
              summary={active.summary}
              onClose={() => setShowContext(false)}
            />
          )}

          {/* 记忆图谱(33):从消息+世界书提取关系图,树形连线,点击节点跳转消息 */}
          {showGraph && active && graph && (
            <div className="px-4 py-2 border-b border-border bg-card/60 shrink-0">
              <div className="max-w-3xl mx-auto">
                <MemoryGraphPanel
                  graph={graph}
                  onJump={jumpToMessage}
                  onClose={() => setShowGraph(false)}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
