// plugins/v2/permissions.ts — v2 插件权限声明与宿主上下文（旧 src/plugins/permissions.ts 移植，0.6.0 新壳适配）。
//
// 契约（docs/plugin-runtime-contract.md §3 / plugins-ecosystem-contract §3 / 03 §5.3）：
//   · 词表 notify / navigate / storage / http / settings；user 插件强制（enforce=true）：未声明调用即抛错。
//   · storage：localStorage 同名键 `app_plugin_storage_v1:<pluginId>:<key>`（R16：localStorage 为准，保持同步 API），
//     key ^[A-Za-z0-9._-]{1,64}$，值 ≤64KB。
//   · http.fetch：仅 https；15s 超时；不跟随重定向；响应截断 1,000,000 字符。
//   · settings：键 `plugin_setting:<pluginId>:<key>`，经注入的 settings 适配器（面板接 kernel presets/getSetting|putSetting）。
//   · 存储/设置/通知/导航/网络全部可按依赖注入（测试不碰全局 localStorage / 真网络）。

import type { PluginHostContext, PluginManifestV2, StorageLike } from "./types";

export const PLUGIN_PERMISSIONS = ["notify", "navigate", "storage", "http", "settings"] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

/** 权限标签的 i18n key 映射（沿用旧 i18n 分片 plugins-eco 的 key）。 */
export const PERMISSION_LABEL_KEY: Record<PluginPermission, string> = {
  notify: "plugins.permission.notify",
  navigate: "plugins.permission.navigate",
  storage: "plugins.permission.storage",
  http: "plugins.permission.http",
  settings: "plugins.permission.settings",
};

export function isPluginPermission(v: string): v is PluginPermission {
  return (PLUGIN_PERMISSIONS as readonly string[]).includes(v);
}

export function hasPermission(
  manifest: Pick<PluginManifestV2, "permissions">,
  perm: PluginPermission
): boolean {
  return manifest.permissions?.includes(perm) ?? false;
}

/** 占位导出（旧契约 §3）：该权限是否未声明。 */
export function missingPermissions(
  manifest: Pick<PluginManifestV2, "permissions">,
  perm: PluginPermission
): boolean {
  return !hasPermission(manifest, perm);
}

export const V2_STORAGE_PREFIX = "app_plugin_storage_v1";
export const V2_SETTINGS_PREFIX = "plugin_setting";
const KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_STORAGE_VALUE_BYTES = 64 * 1024;
const HTTP_TIMEOUT_MS = 15_000;
const MAX_HTTP_RESPONSE_CHARS = 1_000_000;

export function v2StorageKey(pluginId: string, key: string): string {
  return `${V2_STORAGE_PREFIX}:${pluginId}:${key}`;
}

export function v2SettingsKey(pluginId: string, key: string): string {
  return `${V2_SETTINGS_PREFIX}:${pluginId}:${key}`;
}

export interface V2SettingsAdapter {
  get(key: string): Promise<string>;
  set(key: string, value: string): Promise<void>;
}

export interface V2HostDeps {
  /** localStorage 替身（缺省 window.localStorage；测试注入内存实现）。 */
  storage?: StorageLike | null;
  notify?: (message: string) => void;
  navigate?: (panelId: string) => void;
  /** 面板/路由 id 是否有效（无效时 navigate 静默忽略，与旧实现一致）。 */
  isPanelId?: (panelId: string) => boolean;
  settings?: V2SettingsAdapter | null;
  fetchImpl?: typeof fetch;
}

export interface V2HostOptions {
  enforce?: boolean;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function assertKey(kind: string, key: string): void {
  if (typeof key !== "string" || !KEY_RE.test(key)) {
    throw new Error(`插件${kind} key 非法：${String(key)}`);
  }
}

function httpFailure(err: unknown, aborted: boolean): Error {
  if (aborted || (err instanceof Error && err.name === "AbortError")) {
    return new Error(`插件 HTTP 请求超时（${HTTP_TIMEOUT_MS / 1000} 秒）`);
  }
  const message = err instanceof Error ? err.message : String(err);
  return new Error(`插件 HTTP 请求失败：${message}`);
}

/** 读取响应文本并限制最大字符数（整包读入后截断）。 */
async function readTextLimited(res: Response, maxChars: number): Promise<string> {
  let text = await res.text();
  if (text.length > maxChars) text = text.slice(0, maxChars);
  return text;
}

/**
 * 构造 v2 插件宿主上下文。enforce 缺省 false（内置放行）；user 插件传 `{ enforce: true }`：
 * 未声明对应权限调用即抛 `插件「id」未声明权限：<perm>`。
 */
export function buildV2HostContext(
  manifest: Pick<PluginManifestV2, "id" | "permissions">,
  deps: V2HostDeps = {},
  opts: V2HostOptions = {}
): PluginHostContext {
  const enforce = opts.enforce ?? false;
  const store = deps.storage === undefined ? defaultStorage() : deps.storage;

  const requirePerm = (perm: PluginPermission): void => {
    if (enforce && !hasPermission(manifest, perm)) {
      throw new Error(`插件「${manifest.id}」未声明权限：${perm}`);
    }
  };

  return {
    notify(message: string): void {
      requirePerm("notify");
      deps.notify?.(message);
    },

    navigate(panelId: string): void {
      requirePerm("navigate");
      const valid = deps.isPanelId === undefined ? true : deps.isPanelId(panelId);
      if (valid) deps.navigate?.(panelId);
    },

    storage: {
      get(key: string): string | null {
        requirePerm("storage");
        assertKey("存储", key);
        return store?.getItem(v2StorageKey(manifest.id, key)) ?? null;
      },
      set(key: string, value: string): void {
        requirePerm("storage");
        assertKey("存储", key);
        if (typeof value !== "string") throw new Error("插件存储的值必须是字符串");
        if (new TextEncoder().encode(value).length > MAX_STORAGE_VALUE_BYTES) {
          throw new Error("插件存储的值超过 64KB 限制");
        }
        if (store === null) throw new Error("本地存储不可用");
        store.setItem(v2StorageKey(manifest.id, key), value);
      },
      remove(key: string): void {
        requirePerm("storage");
        assertKey("存储", key);
        store?.removeItem(v2StorageKey(manifest.id, key));
      },
    },

    http: {
      async fetch(
        url: string,
        init?: { method?: string; headers?: Record<string, string>; body?: string }
      ): Promise<{ status: number; text: string }> {
        requirePerm("http");
        if (typeof url !== "string" || !url.startsWith("https://")) {
          throw new Error("插件 HTTP 请求仅允许 https");
        }
        const fetchImpl = deps.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
        if (fetchImpl === null) throw new Error("插件 HTTP 请求不可用：fetch 未实现");
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
        try {
          let res: Response;
          try {
            res = await fetchImpl(url, { ...init, redirect: "manual", signal: controller.signal });
          } catch (err) {
            throw httpFailure(err, controller.signal.aborted);
          }
          if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
            throw new Error("插件 HTTP 请求不允许重定向");
          }
          let text: string;
          try {
            text = await readTextLimited(res, MAX_HTTP_RESPONSE_CHARS);
          } catch (err) {
            throw httpFailure(err, controller.signal.aborted);
          }
          return { status: res.status, text };
        } finally {
          clearTimeout(timer);
        }
      },
    },

    settings: {
      async get(key: string): Promise<string> {
        requirePerm("settings");
        assertKey("设置", key);
        if (deps.settings == null) throw new Error("插件设置服务不可用");
        return deps.settings.get(v2SettingsKey(manifest.id, key));
      },
      async set(key: string, value: string): Promise<void> {
        requirePerm("settings");
        assertKey("设置", key);
        if (typeof value !== "string") throw new Error("插件设置的值必须是字符串");
        if (deps.settings == null) throw new Error("插件设置服务不可用");
        await deps.settings.set(v2SettingsKey(manifest.id, key), value);
      },
    },
  };
}
