import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useSettingsStore } from "@/stores/useSettingsStore";
import { useAppConfigStore, applyFontSize } from "@/stores/useAppConfigStore";
import { useAppModeStore } from "@/stores/useAppModeStore";
import { useChatStore } from "@/stores/useChatStore";
import { useT } from "@/lib/i18n";
import { showToast } from "@/components/ui/Toast";
import { useEscapeClose } from "@/hooks/useEscapeClose";
import { PluginManager } from "@/components/plugins/PluginManager";
import { KnowledgeManager } from "@/components/knowledge/KnowledgeManager";
import { DataManager } from "./DataManager";
import { AdapterConfigDialog } from "@/components/adapters/AdapterConfigDialog";
import { McpManager } from "./McpManager";
import { SkillManager } from "@/components/skills/SkillManager";
import { MemoryManager } from "./MemoryManager";
import { CharacterManager } from "@/components/characters/CharacterManager";
import { LorebookManager } from "@/components/characters/LorebookManager";
import { TranslateManager } from "./TranslateManager";
import { PresetManager } from "./PresetManager";
import { SamplerManager } from "./SamplerManager";
import { BudgetPanel } from "./BudgetPanel";
import { RegexManager } from "./RegexManager";
import { CacheManager } from "./CacheManager";
import { TavernAssistant } from "./TavernAssistant";
import { SimulationSettings } from "./SimulationSettings";
import type { ModelConfig, ModelParameters } from "@/types";
import { ModelsTab } from "./settings-dialog/ModelsTab";
import { GeneralTab } from "./settings-dialog/GeneralTab";
import { DrawingTab } from "./settings-dialog/DrawingTab";

interface Props {
  open: boolean;
  onClose: () => void;
}

/** 工作模式专属设置 tab */
const WORK_TABS = [
  "models",
  "general",
  "plugins",
  "kb",
  "adapter",
  "mcp",
  "skills",
  "memory",
] as const;
/** 酒馆模式专属设置 tab */
const TAVERN_TABS = ["characters", "lore", "presets", "regex", "cache", "assistant"] as const;
/** 酒馆推演子模式专属设置 tab */
const SIMULATE_TABS = ["simulate"] as const;
/** 两种模式共用的 tab */
const COMMON_TABS = ["data", "translate", "drawing", "sampler", "budget"] as const;

type TabKey =
  | (typeof WORK_TABS)[number]
  | (typeof TAVERN_TABS)[number]
  | (typeof SIMULATE_TABS)[number]
  | (typeof COMMON_TABS)[number];

/** 停止串的落盘格式：每行一个，去首尾空白、丢空行。
 *  ⚠️ 只在 blur / 保存时调用 —— 输入期间必须保留 textarea 原文（含换行），
 *  否则 onChange 里立刻 trim+filter 会把回车产生的尾随换行当场吞掉，
 *  用户永远敲不出第二行（T-027）。 */
function parseStoppingStrings(text: string): string[] {
  return text
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
}

export function SettingsDialog({ open, onClose }: Props) {
  const t = useT();
  const s = useSettingsStore();
  const cfg = useAppConfigStore();
  const mode = useAppModeStore((s) => s.mode);
  const subMode = useAppModeStore((s) => s.tavernSubMode);
  const workSubMode = useAppModeStore((s) => s.workSubMode);
  const [models, setModels] = useState<ModelConfig[]>(s.models);
  const [active, setActive] = useState(s.activeModel);
  const [temp, setTemp] = useState(s.defaultParameters.temperature || 0.7);
  const [maxT, setMaxT] = useState(s.defaultParameters.max_tokens || 2048);
  // T-027: 停止串先用本地草稿承接原始文本（含换行），blur/保存时才解析落盘。
  // 旧实现 value 直接取 store 数组 join("\n") + onChange 立刻 split/trim/filter，
  // 回车换行当场消失（无法输入第二行），且每个按键写一次 sled。
  const [stoppingDraft, setStoppingDraft] = useState((s.stoppingStrings || []).join("\n"));
  const [fontSize, setFontSize] = useState(cfg.fontSize);
  const [locale, setLocale] = useState(cfg.locale);
  const [profileName, setProfileName] = useState("");
  /** 绘图「测试连接」状态：ok/offline 显示服务信息，error 显示可读错误 */
  const [drawProbe, setDrawProbe] = useState<{
    kind: "ok" | "offline" | "error";
    text: string;
  } | null>(null);
  const [drawTesting, setDrawTesting] = useState(false);
  /** 进入设置时落在哪个 tab —— 也是「返回」要回到的那一格。
   *  2026-09-25 开发者反馈：「点了是退出弹窗，反而不是回到当初的设置那一筐」。
   *  根因是这里原先**没有「上一层」的概念**，面板只能拿 onClose 当返回键，
   *  于是「返回」= 整个弹窗关掉。现在「返回」= 回到这一格，弹窗不动。 */
  const homeTab: TabKey =
    mode === "tavern" ? (subMode === "simulate" ? "simulate" : "characters") : "models";
  const [tab, setTab] = useState<TabKey>(homeTab);
  const [showWizard, setShowWizard] = useState(false);
  // 工作模式自动记忆(记忆卡)开关 + 临时会话:实时同步 store
  const workAutoSummarize = useChatStore((s) => s.workAutoSummarize);
  const workTempMode = useChatStore((s) => s.workTempMode);

  // ⚠️ 跨 scope 串值修复(2026-10-23):上面几个 useState 只在挂载那一刻取值,
  //    而 Header 是**常驻挂载**(原先 key 只有 mode,连工作子模式都不重挂),
  //    用户切过 对话/工作 再打开设置,看到的是启动时那套值,保存就把旧 scope
  //    的采样参数写进新 scope。这里在「关闭→打开」或 scope 变化时重新从 store 同步。
  //    只在两个时机同步,**不随 store 变化实时覆盖** —— 否则用户正在表单里改的值
  //    会被一次无关的 store 更新(如模型列表刷新)打回原样。
  // T-133: key 必须包含 tavernSubMode —— rp↔simulate 切换时 tab 集合与默认面板
  // 完全不同;不含子模式会保留旧 tab(按钮无高亮、渲染错面板)。
  const scopeKey = `${mode}:${workSubMode}:${subMode}`;
  const prevOpen = useRef(false);
  const prevScopeKey = useRef(scopeKey);
  useEffect(() => {
    const justOpened = open && !prevOpen.current;
    const scopeChanged = prevScopeKey.current !== scopeKey;
    prevOpen.current = open;
    prevScopeKey.current = scopeKey;
    if (!open || (!justOpened && !scopeChanged)) return;
    // 用 getState() 而不是渲染期快照 `s`:effect 执行时 store 可能已经换成新 scope
    const st = useSettingsStore.getState();
    setModels([...st.models]);
    setActive(st.activeModel);
    setTemp(st.defaultParameters.temperature ?? 0.7);
    setMaxT(st.defaultParameters.max_tokens ?? 2048);
    setStoppingDraft((st.stoppingStrings || []).join("\n"));
    // 子模式变化后旧 tab 可能不在新 tabs 列表里 —— 切回该模式的首页
    if (scopeChanged) setTab(homeTab);
  }, [open, scopeKey, homeTab]);

  // 当前模式的 tab 顺序:专属在前,通用在后(酒馆按子模式分)
  const tabs: TabKey[] =
    mode === "tavern"
      ? [...(subMode === "simulate" ? SIMULATE_TABS : TAVERN_TABS), ...COMMON_TABS]
      : [...WORK_TABS, ...COMMON_TABS];

  // T-133 渲染守卫:旧 tab 若不属于当前模式的 tabs,按首页渲染(而不是渲染
  // 一个已不存在的面板,例如 rp→simulate 后仍显示角色管理)。
  const activeTab: TabKey = tabs.includes(tab) ? tab : homeTab;

  // Escape 关闭(此前只有右上角小 X,按 Esc 退不出;打开时才监听)
  useEscapeClose(open ? onClose : undefined);

  if (!open) return null;

  const tabLabel = (k: TabKey): string => {
    const map: Record<TabKey, string> = {
      models: t("settings.models"),
      general: t("settings.general"),
      plugins: t("settings.plugins"),
      kb: t("kb.title"),
      adapter: t("settings.adapter"),
      mcp: t("settings.mcp"),
      skills: t("settings.skills"),
      memory: t("settings.memory"),
      characters: t("settings.characters"),
      lore: t("settings.lore"),
      presets: t("settings.presets"),
      regex: t("settings.regex"),
      cache: t("settings.cache"),
      assistant: t("settings.assistant"),
      simulate: t("settings.simulate"),
      data: t("settings.data"),
      translate: t("settings.translate"),
      drawing: t("settings.drawing"),
      sampler: t("settings.sampler"),
      budget: t("settings.budget"),
    };
    return map[k];
  };

  /** 把停止串草稿解析后落盘；与已存值相同则跳过（blur 与保存不重复写） */
  const commitStoppingStrings = async () => {
    const next = parseStoppingStrings(stoppingDraft);
    const prev = useSettingsStore.getState().stoppingStrings || [];
    if (next.length === prev.length && next.every((v, i) => v === prev[i])) return;
    await s.setStoppingStrings(next);
  };

  // T-097: s.save() 失败必须提示且不关闭弹窗 —— 旧实现 floating promise,
  //        用户以为保存成功、实际什么都没落盘。
  const save = async () => {
    try {
      await commitStoppingStrings();
      commitModelParams();
      s.setDefaultParameters({ temperature: temp, max_tokens: maxT });
      cfg.setFontSize(fontSize);
      applyFontSize(fontSize);
      cfg.setLocale(locale);
      await s.save();
    } catch (e) {
      showToast("error", `${t("settings.saveFailed")} ${String(e)}`);
      return;
    }
    onClose();
  };

  /** 思考开关/强度是即时生效的：here be floating promise — 显式 catch 并提示 */
  const saveThinkingConfig = () => {
    void s.save().catch((e: unknown) => {
      showToast("error", `${t("settings.saveFailed")} ${String(e)}`);
    });
  };

  // F2 per-model 参数行内编辑：只改本地草稿，保存按钮才提交到 store/落盘。
  // T-098: 旧实现每敲一个键就 updateModel 全局 store —— 点「取消」不回滚，
  //        之后任何一次 save() 都会把已取消的值落库。
  // T-095: 清空输入框(undefined)必须 delete 该键，否则旧值被原样保留、
  //        无法回到 scope 默认值。
  const patchModelParams = (
    i: number,
    params: { temperature?: number | undefined; max_tokens?: number | undefined }
  ) => {
    const merged: ModelParameters = { ...(models[i]?.parameters || {}) };
    for (const [k, v] of Object.entries(params)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        merged[k as keyof ModelParameters] = v;
      } else {
        delete merged[k as keyof ModelParameters];
      }
    }
    setModels(models.map((m, j) => (j === i ? { ...m, parameters: merged } : m)));
  };

  /** 把 per-model 草稿提交到 store（保存时调用；取消则直接丢弃） */
  const commitModelParams = () => {
    for (const m of models) {
      if (m.parameters === undefined) continue;
      s.updateModel(m.name, { parameters: m.parameters });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center"
      onClick={onClose}
    >
      <div
        className="bg-card border border-border rounded-lg w-[600px] max-h-[80vh] flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold">
            {mode === "tavern"
              ? subMode === "simulate"
                ? t("settings.simTitle")
                : t("settings.tavernTitle")
              : workSubMode === "chat"
                ? t("settings.workChatTitle")
                : t("settings.workWorkTitle")}
          </h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-muted">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex border-b border-border px-4 overflow-x-auto">
          {tabs.map((k) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className={`px-3 py-2 text-xs border-b-2 whitespace-nowrap ${activeTab === k ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}
            >
              {tabLabel(k)}
            </button>
          ))}
        </div>
        {/* ⚠️ min-h-0 不能删：flex 子项的 min-height 默认是 auto（=不许缩到内容高度以下），
            少了它，超长内容（如展开一个几千字的预设模板）会把弹窗顶高、把底部「取消/保存」
            整条推出视口 —— 实测 1264x569 下取消按钮 top=796、visibleH=0，用户按不到任何退出键。
            加上 min-h-0 后滚动条才真正接管，底部按钮恒定可见。 */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {activeTab === "models" && (
            <ModelsTab
              models={models}
              setModels={setModels}
              active={active}
              setActive={setActive}
              profileName={profileName}
              setProfileName={setProfileName}
              showWizard={showWizard}
              setShowWizard={setShowWizard}
              patchModelParams={patchModelParams}
              s={s}
            />
          )}
          {activeTab === "general" && (
            <GeneralTab
              fontSize={fontSize}
              setFontSize={setFontSize}
              locale={locale}
              setLocale={setLocale}
              temp={temp}
              setTemp={setTemp}
              maxT={maxT}
              setMaxT={setMaxT}
              stoppingDraft={stoppingDraft}
              setStoppingDraft={setStoppingDraft}
              commitStoppingStrings={commitStoppingStrings}
              saveThinkingConfig={saveThinkingConfig}
              workAutoSummarize={workAutoSummarize}
              workTempMode={workTempMode}
              s={s}
            />
          )}
          {activeTab === "plugins" && <PluginManager />}
          {activeTab === "kb" && <KnowledgeManager />}
          {activeTab === "data" && <DataManager />}
          {activeTab === "adapter" && (
            <AdapterConfigDialog open embedded onClose={() => setTab("models")} />
          )}
          {activeTab === "mcp" && <McpManager />}
          {activeTab === "skills" && <SkillManager />}
          {activeTab === "memory" && <MemoryManager />}
          {activeTab === "characters" && <CharacterManager />}
          {activeTab === "lore" && <LorebookManager onBack={() => setTab(homeTab)} />}
          {activeTab === "translate" && <TranslateManager />}
          {activeTab === "drawing" && (
            <DrawingTab
              s={s}
              drawProbe={drawProbe}
              setDrawProbe={setDrawProbe}
              drawTesting={drawTesting}
              setDrawTesting={setDrawTesting}
            />
          )}
          {activeTab === "presets" && <PresetManager onBack={() => setTab(homeTab)} />}
          {activeTab === "sampler" && <SamplerManager />}
          {activeTab === "budget" && <BudgetPanel />}
          {activeTab === "regex" && <RegexManager onBack={() => setTab(homeTab)} />}
          {activeTab === "cache" && <CacheManager />}
          {activeTab === "assistant" && <TavernAssistant />}
          {activeTab === "simulate" && <SimulationSettings />}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border">
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-xs rounded border border-input hover:bg-muted"
          >
            {t("settings.cancel")}
          </button>
          <button
            onClick={save}
            className="px-4 py-1.5 text-xs rounded bg-primary text-primary-foreground hover:bg-primary/90"
          >
            {t("settings.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
