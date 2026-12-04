// stores/tavern/types.ts — 酒馆 store 的状态类型（从 useTavernStore.ts 拆出）
import type { StoreApi } from "zustand";
import type { ModelConfig, TavernConversation } from "@/types";

export interface TavernState {
  conversations: TavernConversation[];
  activeId: string | null;
  isStreaming: boolean;
  /** 当前流式请求 id(取消用) */
  activeRequestId: string | null;
  /** 内置翻译:目标语言(默认中文) */
  translateTargetLang: string;
  /** 自动翻译:每条 AI 回复完成后自动出译文 */
  autoTranslate: boolean;
  /** 自动摘要(酒馆 Summarize):历史超阈值自动总结,省 token 保记忆 */
  autoSummarize: boolean;
  /** 自动滑卡(酒馆 Auto-Swipe):回复太短自动换一版 */
  autoSwipe: boolean;
  /** 正在翻译中的消息 id(按钮 loading 态) */
  translatingIds: string[];
  loaded: boolean;

  load: () => Promise<void>;
  createWithCharacter: (
    characterId: string,
    opts?: { personaId?: string }
  ) => Promise<TavernConversation>;
  /** 群聊:多选角色建群聊会话(≥2);开场白 = 各角色 first_mes 依次写入 */
  createGroupChat: (
    charIds: string[],
    opts?: { personaId?: string }
  ) => Promise<TavernConversation>;
  /** 群聊:切换当前选中发言角色(手动模式) */
  setGroupActiveChar: (convId: string, charId: string) => Promise<void>;
  /** 群聊:自动回应开关 */
  setAutoRespond: (convId: string, on: boolean) => Promise<void>;
  saveConv: (conv: TavernConversation) => Promise<void>;
  removeConv: (id: string) => Promise<void>;
  setActive: (id: string | null) => void;
  setPersona: (convId: string, personaId: string | null) => Promise<void>;
  /** 会话绑定模型(共用工作模式模型配置;空 = 全局 activeModel) */
  setModel: (convId: string, modelName: string) => Promise<void>;
  /** 会话绑定采样器预设(酒馆 API 响应配置;空 = 模型参数 ?? 全局默认) */
  setSamplerPreset: (convId: string, presetId: string | null) => Promise<void>;
  /** 会话绑定世界书(聊天级,可多选) */
  setLorebooks: (convId: string, lorebookIds: string[]) => Promise<void>;
  /** 双记忆槽(26):Author's Note 第二槽(靠近生成处的当前指令) */
  setNote: (convId: string, note: string) => Promise<void>;
  /** 钉住区(40):关键承诺/伏笔/人物关系钉入常驻上下文 */
  setPinned: (convId: string, pinned: string) => Promise<void>;
  /** Chat Break 软重置(29):清短程历史,保留摘要/世界书状态/Persona/时间线 */
  softReset: (convId: string) => Promise<void>;
  setTranslateTargetLang: (lang: string) => void;
  setAutoTranslate: (on: boolean) => void;
  setAutoSummarize: (on: boolean) => void;
  setAutoSwipe: (on: boolean) => void;
  /** 自动摘要:历史超阈值 → 用当前模型总结合并进 conv.summary */
  summarizeIfNeeded: (convId: string) => Promise<void>;
  /** 翻译指定消息(译文存进消息 translation 并落盘) */
  translateMessage: (convId: string, msgId: string) => Promise<void>;
  /** 解析会话实际使用的模型(会话绑定优先,回退全局) */
  resolveModel: (conv: TavernConversation) => ModelConfig | undefined;
  /** 流式发送 RP 消息(独立于工作模式 sendMessage,直连 streamChat) */
  sendMessage: (content: string) => Promise<void>;
  /** 群聊发送(内部:手动 = activeCharId 角色回复;自动 = AI 自选角色) */
  sendGroupMessage: (content: string) => Promise<void>;
  /** Swipe 滑卡:◀/▶ 切换回复版本;到边界(向右)则重放生成新版本 */
  swipe: (msgId: string, direction: -1 | 1) => Promise<void>;
  /** 重放生成新版本(仅最后一条 assistant 支持,酒馆语义) */
  swipeGenerate: (msgId: string) => Promise<void>;
  /** 继续生成(酒馆 Continue):以上一条回复结尾为前缀,续写生成新内容 */
  continueMessage: (msgId: string) => Promise<void>;
  /** 编辑消息正文:variants 是版本展示真源,同步写回 variants[variantIndex] */
  editMessage: (msgId: string, content: string) => Promise<void>;
  /** 冒充回复(酒馆 Impersonate):以当前角色身份手动写入一条 assistant 消息,不走 AI */
  impersonate: (content: string) => Promise<void>;
  /** 会话消息变量(酒馆 {{var::x}} 宏):设置单个变量并落盘 */
  setVariable: (convId: string, name: string, value: string) => Promise<void>;
  /** 移除会话消息变量 */
  removeVariable: (convId: string, name: string) => Promise<void>;
  /** 数据银行/聊天附件:添加附件(名字+内容)并落盘 */
  addAttachment: (convId: string, name: string, content: string) => Promise<void>;
  /** 数据银行/聊天附件:删除附件 */
  removeAttachment: (convId: string, attachmentId: string) => Promise<void>;
  cancelGeneration: () => void;
  getActive: () => TavernConversation | undefined;
}

/** 当前在途生成的收尾入口(T-026)：cancelGeneration 通过它落盘已生成正文。 */
export interface ActiveGeneration {
  convId: string;
  msgId: string;
  finish: (errText?: string) => Promise<void>;
}

export type TavernSet = StoreApi<TavernState>["setState"];
export type TavernGet = StoreApi<TavernState>["getState"];
