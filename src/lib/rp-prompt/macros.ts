// lib/rp-prompt/macros.ts — 会话消息变量宏（酒馆 {{var::name}} / {{getvar::name}}）

/**
 * 会话消息变量替换(酒馆 {{var::name}} / {{getvar::name}} 宏):
 * 在既有 {{char}}/{{user}} 等替换之后应用;未定义的变量替换为空串。
 * 纯函数,方便单测。
 */
export function resolveVarMacros(text: string, vars: Record<string, string> | undefined): string {
  if (!text || !vars) return text;
  return text.replace(
    /\{\{var::([^}]+)\}\}|\{\{getvar::([^}]+)\}\}/g,
    (_m, a: string, b: string) => {
      const key = (a || b || "").trim();
      return key ? (vars[key] ?? "") : "";
    }
  );
}
