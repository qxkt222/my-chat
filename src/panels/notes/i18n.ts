// panels/notes/i18n.ts — 面板翻译器：优先壳注入的 i18n.t；分片尚未注册（返回 key）时回退本面板分片。
import { notesV6Messages } from "@/lib/i18n/v6/notes";
import type { PanelI18n } from "../types";

export type NotesT = (key: string, vars?: Record<string, string | number>) => string;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let s = template;
  for (const [k, v] of Object.entries(vars)) {
    s = s.replace(new RegExp(`\\{${k}\\}`, "g"), () => String(v));
  }
  return s;
}

export function createNotesT(i18n: PanelI18n): NotesT {
  const locale = i18n.locale.startsWith("en") ? "en" : "zh";
  return (key, vars) => {
    const fromHost = i18n.t(key, vars);
    if (fromHost !== key) return fromHost;
    const entry = notesV6Messages[key];
    if (entry === undefined) return key;
    const template = entry[locale] ?? entry["zh"] ?? key;
    return interpolate(template, vars);
  };
}
