// panels/plugins/runtime.ts — 面板级运行时装配（legacy v1 管线 / v2 宿主 / 文件读写小工具）。

import type { PanelHostApi } from "@/host/types";
import type { JsonValue, KernelClient } from "@/kernel/types";
import { createAuditTrail, type PluginAuditTrail } from "@/plugins/v3/audit";
import { createDefaultLegacyBridge } from "@/legacy-plugins/builtin";
import { LegacyPluginHost } from "@/legacy-plugins/pipeline";
import { V2PluginHost } from "@/plugins/v2/runtime";
import type { V2SettingsAdapter } from "@/plugins/v2/permissions";

export interface PanelRuntimeDeps {
  kernel: KernelClient;
  host: PanelHostApi;
  notify?: (message: string) => void;
}

/** v2 `ctx.settings` 适配器：经内核 `presets/getSetting|putSetting` 读写旧键 `plugin_setting:<id>:<key>`。 */
export function createV2SettingsAdapter(kernel: KernelClient): V2SettingsAdapter {
  return {
    async get(key: string): Promise<string> {
      const res = await kernel.rpc<JsonValue>("presets", "getSetting", { key });
      if (typeof res === "object" && res !== null && !Array.isArray(res)) {
        const value = (res as Record<string, JsonValue>)["value"];
        return typeof value === "string" ? value : "";
      }
      return "";
    },
    async set(key: string, value: string): Promise<void> {
      await kernel.rpc<JsonValue>("presets", "putSetting", { key, value });
    },
  };
}

/** legacy v1 管线宿主（8 内置 + localStorage 已装声明式插件；bridge 经 kernel/host）。 */
export function createLegacyHost(deps: PanelRuntimeDeps): LegacyPluginHost {
  const bridge = createDefaultLegacyBridge({
    kernel: deps.kernel,
    host: deps.host,
    notify: (message) => deps.notify?.(message),
  });
  return new LegacyPluginHost({
    bridge,
    notify: (message) => deps.notify?.(message),
    getConversationMessages: () => [],
  });
}

/** v2 兼容宿主（扫描 `<filesRoot>/plugins`；启用入口 Blob import + 运行时全局注入）。 */
export function createV2Host(
  deps: PanelRuntimeDeps & { filesRoot: string; audit: PluginAuditTrail }
): V2PluginHost {
  return new V2PluginHost({
    fs: deps.host.fs,
    pluginsDir: `${deps.filesRoot.replace(/[\\/]+$/, "")}/plugins`,
    hostDeps: {
      notify: (message) => deps.notify?.(message),
      navigate: (panelId) => deps.notify?.(`navigate → ${panelId}`),
      settings: createV2SettingsAdapter(deps.kernel),
    },
    audit: deps.audit,
    log: (message) => deps.notify?.(message),
  });
}

/** 字节 → base64（分块，避免 fromCharCode 栈溢出）。 */
export function bytesToBase64(data: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < data.length; i += CHUNK) {
    binary += String.fromCharCode(...data.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** 选文件 → 读字节 → base64（未选返回 null；读失败抛错）。 */
export async function pickAndReadBase64(
  host: Pick<PanelHostApi, "dialog" | "fs">,
  filters: { name: string; extensions: string[] }[]
): Promise<{ path: string; base64: string; bytes: number } | null> {
  const path = await host.dialog.openFile({ filters });
  if (path === "") return null;
  const bytes = await host.fs.readBytes(path);
  return { path, base64: bytesToBase64(bytes), bytes: bytes.byteLength };
}

/** 生成默认审计轨迹（面板实例持有一份；沙箱越权与 v2 启停均写这里）。 */
export function createPanelAudit(): PluginAuditTrail {
  return createAuditTrail();
}

/** 把模板文件写到 `<filesRoot>/exports/dev-plugins/<id>/`（仅 v6/files/exports 子树，host.fs 允许写）。 */
export async function saveTemplateToExports(
  host: Pick<PanelHostApi, "fs">,
  filesRoot: string,
  id: string,
  files: Record<string, string>
): Promise<string> {
  const root = filesRoot.replace(/[\\/]+$/, "");
  const target = `${root}/exports/dev-plugins/${id}`;
  await host.fs.mkdir(target);
  for (const [rel, content] of Object.entries(files)) {
    const abs = `${target}/${rel}`;
    const parent = abs.slice(0, abs.lastIndexOf("/"));
    if (parent !== target) {
      try {
        await host.fs.mkdir(parent);
      } catch {
        // 目录可能已存在
      }
    }
    await host.fs.writeText(abs, content);
  }
  return target;
}
