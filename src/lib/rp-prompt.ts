// lib/rp-prompt.ts — 角色扮演提示词组装(纯函数)
//
// 酒馆风格:把角色卡字段 + 世界书命中 + Persona 描述,经预设模板渲染成
// 一个 system_prompt,再走现有 sendMessage 链路(缓存友好:system 在前,
// knowledge 尾部的顺序不变)。
//
// 实现按职责拆分在 ./rp-prompt/ 下,这里只做统一再导出(对外路径与导出名不变)。

export * from "./rp-prompt/types";
export * from "./rp-prompt/lorebook";
export * from "./rp-prompt/macros";
export * from "./rp-prompt/group";
export * from "./rp-prompt/build";
export * from "./rp-prompt/inject";
