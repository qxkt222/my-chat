import type { Message } from "./message";

// ── Character cards (角色扮演 / 酒馆风格) ────────────────
export interface LoreEntry {
  /** Trigger keywords (case-insensitive substring match against recent chat) */
  keys: string[];
  /** Optional secondary keys (AND/NOT refinement) — kept for card compatibility */
  keyssecondary?: string[] | undefined;
  content: string;
  /** Always injected regardless of keywords */
  constant?: boolean | undefined;
  /** Only injected when secondary keys also match */
  selective?: boolean | undefined;
  /** Numeric insertion order — larger = injected later */
  insertion_order?: number | undefined;
  /** before_char | after_char — kept for card compatibility */
  position?: string | undefined;
  enabled?: boolean | undefined;
  comment?: string | undefined;
  /** 关键词大小写敏感(酒馆 Case Sensitive) */
  case_sensitive?: boolean | undefined;
  /** 命中后按概率注入,0-100(酒馆 Probability);缺省/100 = 恒注入 */
  probability?: number | undefined;
  /** 递归激活:条目内容引用其他条目关键词时连锁拉入(酒馆 Recursion) */
  recursive?: boolean | undefined;
  /** 关键词按正则匹配(酒馆 World Info regex;编译失败回退字面量) */
  regex?: boolean | undefined;
  /** 关键词全词匹配(酒馆 Match Whole Words):ASCII 词按词边界匹配;中文无词边界退化为包含 */
  match_whole_words?: boolean | undefined;
  /** 最小激活次数(酒馆 Min Activations):关键词在扫描文本出现 ≥ N 次才注入,缺省 1 */
  min_activations?: number | undefined;
  /** 常驻(酒馆 Timed WI sticky):命中后保持常驻上下文,直到软重置/手动清除 */
  sticky?: boolean | undefined;
  /** 冷却(酒馆 Timed WI cooldown):命中后接下来 N 轮不重复注入 */
  cooldown?: number | undefined;
}

export interface CharacterBook {
  name?: string | undefined;
  description?: string | undefined;
  scan_depth?: number | undefined;
  token_budget?: number | undefined;
  entries: LoreEntry[];
}

export interface CharacterCard {
  id: string;
  /** spec version detected on import: "" (V1 flat) | "2" | "3" */
  specVersion: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  creator_notes: string;
  system_prompt: string;
  post_history_instructions: string;
  alternate_greetings: string[];
  tags: string[];
  creator: string;
  character_version: string;
  character_book?: CharacterBook | undefined;
  /** 酒馆扩展数据(含 emotions 表情配置:extensions.emotions.{key}.{name,source}) */
  extensions?: Record<string, unknown> | undefined;
  /** V3 扩展:深度提示词(酒馆 Depth Prompt)——对话进行到第 N 条消息时注入
   *  该提示(如中段作者注/转折指令);对话未到深度时不激活 */
  depth_prompt?: { depth: number; prompt: string } | undefined;
  /** Absolute path of the avatar PNG (empty = none) */
  avatarPath: string;
  /** 绑定的 RP 提示词预设 id(自定义,导出时忽略,酒馆兼容) */
  presetId?: string | undefined;
  /** 绑定的独立世界书 id 列表(角色级,发送时与全局/内嵌/Persona/会话合并) */
  lorebookIds?: string[] | undefined;
  favorite?: boolean | undefined;
  created_at: string;
  updated_at: string;
}

/** 用户自己的角色扮演 —— 酒馆 Persona:名称 + 描述 + 头像 */
export interface Persona {
  id: string;
  name: string;
  description: string;
  /** Absolute path of the persona avatar PNG (empty = none) */
  avatarPath: string;
  /** 绑定的世界书 id 列表(我的角色可同时启用多本;旧单值字段的迁移见 load) */
  lorebookIds?: string[] | undefined;
  /** 兼容旧数据:单值绑定(读取时并入 lorebookIds) */
  lorebookId?: string | undefined;
  created_at: string;
}

/** 角色扮演提示词预设(主提示词模板)
 *
 *  2026-09-25 起从「一套预设生效」扩展为「全局条目名册」：每一行既是可独立编辑的预设，
 *  也可以作为名册里的一条**条目**参与拼装（对齐酒馆 Prompts 列表的逐条开关）。
 *  三条新字段都是可选的 —— 旧数据没有它们时按「未启用、无分组、排最后」处理，
 *  所以读旧文件不会炸、行为也不变。 */
export interface PromptPreset {
  id: string;
  name: string;
  description: string;
  /** Template with {{char}}/{{user}}/{{description}}/{{personality}}/… placeholders */
  template: string;
  is_preset: boolean;
  created_at: string;
  /** 是否参与名册拼装（酒馆的逐条开关）。缺省/undefined = **未启用**。
   *  ⚠️ 旧数据没有这个键，所以只能判 `=== true`，不能用真值判断。 */
  enabled?: boolean | undefined;
  /** 归属的导入批次（预设包名）。缺省 = 内置或无分组，UI 归到最后一区。 */
  group?: string | undefined;
  /** 包内拼装顺序（升序）。缺省 = 排在该包末尾。 */
  order?: number | undefined;
}

/** 名册的全局索引（落盘在 presets/roster-index.json）
 *
 *  为什么要有它：逐条开关（enabled）存在各条目自己的 JSON 里就够了，
 *  但**包的顺序**与**包内顺序**是全局属性，没有归属文件可写 —— 需要一个锚。
 *  这也是「全局、与角色无关」这条设计的落地点：换角色、换会话都读同一份。 */
export interface PresetRosterIndex {
  /** 包的展示顺序；未列出的包排在后面（按包名排序兜底） */
  groupOrder: string[];
  /** 包名 → 该包内条目 id 的顺序 */
  entryOrder: Record<string, string[]>;
  updated_at: string;
}

/** 酒馆模式 RP 会话(独立存储于 %APPDATA%\com.my-chat\tavern\*.json,
 *  与工作模式 sled 完全隔离,互不干扰) */
export interface TavernConversation {
  id: string;
  character_id: string;
  character_name: string;
  /** 绑定的 Persona id({{user}} 宏 = 该 Persona 名);空 = 全局激活 */
  persona_id?: string | undefined;
  /** 会话绑定的模型名(共用工作模式的模型配置);空 = 用全局 activeModel */
  model_name?: string | undefined;
  /** 会话绑定的采样器预设 id(酒馆 API 响应配置);空 = 模型参数 ?? 全局默认 */
  samplerPresetId?: string | undefined;
  /** 会话额外启用的世界书 id 列表(聊天级绑定,酒馆 Chat Lore) */
  lorebookIds?: string[] | undefined;
  /** 自动生成的对话摘要(酒馆 Summarize:历史超阈值自动总结,省 token 保记忆) */
  summary?: string | undefined;
  /** 自动记忆记账:上次摘要时的消息数(距上次总结新增消息数判定,防每轮重复总结) */
  summary_msg_count?: number | undefined;
  /** 双记忆槽(26):Author's Note 第二槽——插靠近生成处(当前指令,短程控制) */
  note?: string | undefined;
  /** Author's Note 插入深度(酒馆 note_depth):聊天内模式在第 N 条消息后插入 */
  note_depth?: number | undefined;
  /** Author's Note 插入位置(酒馆 note_position):"in_chat"= 聊天内 / "prompt"= prompt 尾部 */
  note_position?: "in_chat" | "prompt" | undefined;
  /** Author's Note 消息角色(酒馆 note_role):system / user / assistant */
  note_role?: "system" | "user" | "assistant" | undefined;
  /** 会话消息变量(酒馆 {{var::name}} 宏):发送时替换 prompt 与消息中的 {{var::x}} */
  variables?: Record<string, string> | undefined;
  /** 定时世界书状态(酒馆 Timed WI):sticky 条目内容常驻列表 + 冷却剩余轮数 */
  timedLore?: { stickyContents: string[]; cooldownLeft: Record<string, number> } | undefined;
  /** 钉住区(40):关键承诺/伏笔/人物关系钉入常驻上下文(稳定前缀区,缓存友好) */
  pinned?: string | undefined;
  /** 群聊:角色 id 列表(单角色会话为空,用 character_id) */
  groupCharIds?: string[] | undefined;
  /** 群聊:当前选中发言的角色 id(手动模式) */
  activeCharId?: string | undefined;
  /** 群聊:自动回应开关(true = AI 自选角色回复,酒馆群聊默认) */
  autoRespond?: boolean | undefined;
  /** 群聊说话队列:自动模式下当前轮到发言的角色下标(groupCharIds 顺序);手动模式忽略 */
  queueIndex?: number | undefined;
  /** 数据银行/聊天附件(酒馆 Data Bank):会话级附件笔记,发送时注入上下文 */
  attachments?: { id: string; name: string; content: string; created_at: string }[] | undefined;
  title: string;
  created_at: string;
  updated_at: string;
  messages: Message[];
}
