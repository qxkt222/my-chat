// ── Plugin ───────────────────────────────────────────────
export interface ChatPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  installed_at: string;
  manifest: PluginManifest;
}

export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  main: string;
  contributes?: PluginContribution;
}

export interface PluginContribution {
  commands?: PluginCommand[];
  skills?: SkillDefinition[];
  settings?: SettingSchema[];
}

export interface PluginCommand {
  id: string;
  title: string;
  handler: string;
}

export interface SkillDefinition {
  name: string;
  description: string;
  systemPrompt: string;
}

export interface SettingSchema {
  key: string;
  type: "string" | "number" | "boolean";
  default: unknown;
  description: string;
}
