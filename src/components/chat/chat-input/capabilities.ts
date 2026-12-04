import type { AppMode, WorkSubMode } from "@/stores/useAppModeStore";

/** 输入区可用的能力集合 */
export interface ChatCapabilities {
  skills: boolean;
  knowledge: boolean;
  mcp: boolean;
  projectInstructions: boolean;
  compare: boolean;
}

const FULL_CAPABILITIES: ChatCapabilities = {
  skills: true,
  knowledge: true,
  mcp: true,
  projectInstructions: true,
  compare: true,
};

const LITE_CAPABILITIES: ChatCapabilities = {
  // 技能 / 知识库 / MCP 在对话模式都「可用但受限」：
  // 技能仅 lite_enabled、MCP 仅白名单；知识库 RAG 完全恢复。
  skills: true,
  knowledge: true,
  mcp: true,
  projectInstructions: false,
  compare: false,
};

/**
 * 工作区子模式 → 能力集合。
 * 「对话」= 轻量：技能仅 lite_enabled、MCP 仅白名单、知识库可用、无项目指令、无多模型对比；
 * 「工作」= 全能力。酒馆模式不参与该判定（保持原有逻辑，即使 workSubMode 有残留值）。
 */
export function capabilitiesFor(mode: AppMode, workSubMode: WorkSubMode): ChatCapabilities {
  return mode === "work" && workSubMode === "chat"
    ? { ...LITE_CAPABILITIES }
    : { ...FULL_CAPABILITIES };
}
