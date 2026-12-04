// stores/useCharacterStore/constants.ts — 角色 store 的常量与内置预设（从 useCharacterStore.ts 拆出）
import type { PromptPreset } from "@/types";

/** 名册索引的文件名（放在 presets/ 下；load 时必须跳过它，否则会被当成一条预设） */
export const ROSTER_INDEX_FILE = "roster-index.json";

// ── 内置 RP 提示词预设(酒馆风格)───────────────────────────
export const BUILTIN_PRESETS: PromptPreset[] = [
  {
    id: "preset-classic-char",
    name: "经典 Char(酒馆原版)",
    is_preset: true,
    description: "SillyTavern 经典主提示词模板,占位符齐全",
    created_at: "",
    template: `角色扮演对话。严格以 {{char}} 的身份扮演,不要跳出角色。

角色设定:
{{description}}

性格:
{{personality}}

场景:
{{scenario}}

示例对话:
{{mes_example}}

{{lorebook}}

请以 {{char}} 的身份直接回应 {{user}},保持角色一致性与连贯性。`,
  },
  {
    id: "preset-immersive-zh",
    name: "中文沉浸 RP",
    is_preset: true,
    description: "中文沉浸式角色扮演,强调细节与氛围",
    created_at: "",
    template: `你正在扮演「{{char}}」,参与一段沉浸式中文角色扮演。

{{description}}
{{personality}}
{{scenario}}

{{lorebook}}

规则:
1. 始终保持 {{char}} 的身份、口吻与立场,绝不跳出角色。
2. 用中文回复,描写动作、神态、环境等细节,让场景生动。
3. 对话与旁白结合,旁白用 *斜体* 或 (括号)。
4. 不要替 {{user}} 做决定或代替其说话。

请开始。`,
  },
  {
    id: "preset-minimal-rp",
    name: "极简 RP",
    is_preset: true,
    description: "轻量角色扮演,提示词最短,适合强模型",
    created_at: "",
    template: `你扮演 {{char}}。{{description}} {{personality}} {{scenario}} {{lorebook}} 与 {{user}} 对话,保持角色。`,
  },
];
