// app/command-palette/parseQuery.ts — 命令面板查询串解析（03 §1.3）：`>` 命令模式、`@` 引用、`/` slash 命令。
// 纯函数，不依赖 React / DOM / shell，便于单测；`src/shell/CommandPalette.tsx` 与聊天输入框（W8/W9）共用。
//
// 约定：
//   · 前缀只在**输入的首个非空白字符**生效："> 主题" → 命令模式，查询 "主题"；
//   · 前缀后必须跟空白或直接结束才识别（"@角色" 与 "@/path" 均可：引用查询直接取剩余文本）；
//   · 无前缀 → mode "default"（三段混排：跳转 / 搜索 / 命令）。

export type PalettePrefix = ">" | "@" | "/";

export interface ParsedPaletteQuery {
  /** 命中的前缀；无前缀为 ""。 */
  prefix: PalettePrefix | "";
  /** 去掉前缀后的查询文本（已 trim）。 */
  text: string;
  /** 原始输入（未 trim），便于回显。 */
  raw: string;
}

const PREFIXES: readonly PalettePrefix[] = [">", "@", "/"];

function isPrefix(ch: string): ch is PalettePrefix {
  return ch === ">" || ch === "@" || ch === "/";
}

/** 解析命令面板输入框文本。 */
export function parsePaletteQuery(raw: string): ParsedPaletteQuery {
  const lead = raw.replace(/^\s+/, "");
  if (lead === "") return { prefix: "", text: "", raw };
  const first = lead.charAt(0);
  if (isPrefix(first)) {
    return { prefix: first, text: lead.slice(1).trim(), raw };
  }
  return { prefix: "", text: lead.trim(), raw };
}

/** 前缀对应的模式名（供 store / 可访问性属性使用）。 */
export function paletteModeForPrefix(
  prefix: PalettePrefix | ""
): "default" | "commands" | "references" | "slash" {
  switch (prefix) {
    case ">":
      return "commands";
    case "@":
      return "references";
    case "/":
      return "slash";
    default:
      return "default";
  }
}

/** 是否为受支持的前缀（UI 提示用）。 */
export function isPalettePrefix(value: string): value is PalettePrefix {
  return (PREFIXES as readonly string[]).includes(value);
}

/** 给定草稿与用户刚输入的字符，判断是否应自动补一个空格（输入 ">" 后方便继续键入）。 */
export function shouldAutoSpaceAfterPrefix(before: string, after: string): boolean {
  if (before.trim() !== "") return false;
  const ch = after.trim();
  return ch.length === 1 && isPrefix(ch);
}
