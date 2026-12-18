// components/simulation/presets.ts — 从 SimulationView 抽出的常量与派生计算
//
// 抽出来的理由：类型预设卡与骰子选项是**配置**，会话过滤与按类型分组是**纯计算**；
// 它们混在 900 行的视图文件里时，既不好找，也没法单独测。

import type {
  SimPacing,
  SimStateMode,
  SimStateUpdate,
  SimType,
  SimulationConversation,
} from "@/types";
import type { DiceResult } from "@/lib/sim-prompt";

/** 类型预设卡:推荐状态/节奏/更新策略 + 说明文案 key */
export const TYPE_PRESETS: {
  type: SimType;
  stateMode: SimStateMode;
  pacing: SimPacing;
  stateUpdate: SimStateUpdate;
}[] = [
  { type: "story", stateMode: "text", pacing: "turn", stateUpdate: "every" },
  { type: "sandbox", stateMode: "text", pacing: "time", stateUpdate: "lazy" },
  { type: "tactical", stateMode: "table", pacing: "turn", stateUpdate: "every" },
];

export const DICE_OPTIONS = ["D100", "D20", "D12", "D10", "D8", "D6", "D4"];

/**
 * 推演类型的中文名/说明。
 *
 * 原先各处用 `sim.type.*` 动态拼 key，但 i18n 里从未定义过这两组
 * key，界面实际显示的是原始 key。这里收敛成组件内常量，保证面板文案正确，
 * 也不用为了 UI 字符串去改公共 i18n 分片。
 */
export const SIM_TYPE_LABEL: Record<SimType, string> = {
  story: "剧情推演",
  sandbox: "世界沙盒",
  tactical: "战术行动",
};

export const SIM_TYPE_DESC: Record<SimType, string> = {
  story: "以剧情推进为主、回合制互动叙事；AI 扮演叙述者与所有配角。",
  sandbox: "世界随时间自主演化，适合经营与探索；可按时间步进或自动连续推演。",
  tactical: "强调规则与数值裁定，带结构化状态表与掷骰判定。",
};

/**
 * 掷骰结果 → 拼进输入框的一行文本。
 *
 * 修复背景：旧代码是 `r.threshold != null ? r.text : r.text`，两支完全相同，
 * 阈值分支等于没写。这里把「有阈值的判定」和「普通掷骰」真正分开：
 * 判定需要明确写出阈值与成败，普通掷骰只报点数。
 */
export function formatDiceForInput(r: DiceResult): string {
  if (r.threshold != null) {
    return `【骰子判定 ${r.dice}】掷出 ${r.roll} / 阈值 ${r.threshold}：${r.pass ? "成功" : "失败"}`;
  }
  return `【掷骰 ${r.dice}】掷出 ${r.roll}`;
}

/** 按搜索词过滤推演会话：匹配标题或世界观设定（大小写不敏感）；空查询返回副本 */
export function filterSimConversations(
  convs: readonly SimulationConversation[],
  query: string
): SimulationConversation[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...convs];
  return convs.filter(
    (c) => c.title.toLowerCase().includes(q) || c.setup.toLowerCase().includes(q)
  );
}

/** 按类型分组；三种类型恒存在，左栏可直接渲染空分组的标题 */
export function groupSimByType(
  convs: readonly SimulationConversation[]
): Record<SimType, SimulationConversation[]> {
  const map: Record<SimType, SimulationConversation[]> = { story: [], sandbox: [], tactical: [] };
  for (const c of convs) map[c.type].push(c);
  return map;
}
