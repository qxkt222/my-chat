// plugins/permissions.ts — 插件权限声明与宿主上下文（契约 §3）
//
// manifest.permissions 词表 + 宿主 ctx 按权限放行：enforce=true 时（对 user 插件强制）
// 未声明的能力抛错；内置插件不受限（调用方传 { enforce: plugin.source !== "builtin" }）。
//
// 依赖方向：Toast / routes(isPanelId) / useNavStore / db。routes 不 import 本模块，
// 本模块也不被 store 静态依赖（user-runtime 在 activate 内动态 import），无循环依赖。

import type { PluginHostContext, PluginManifestV2 } from "./types";
import { showToast } from "@/components/ui/Toast";
import { isPanelId } from "@/router/routes";
import { useNavStore } from "@/router/useNavStore";
import { dbGetSetting, dbSaveSetting } from "@/lib/ipc/db";

export const PLUGIN_PERMISSIONS = ["notify", "navigate", "storage", "http", "settings"] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

/** 权限标签的 i18n key 映射（字面量集中在此，便于审计识别引用）。 */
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

export function hasPermission(manifest: PluginManifestV2, perm: PluginPermission): boolean {
  return manifest.permissions?.includes(perm) ?? false;
}

/** 占位导出（契约 §3）：该权限是否未声明。 */
export function missingPermissions(manifest: PluginManifestV2, perm: PluginPermission): boolean {
  return !hasPermission(manifest, perm);
}

const KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const STORAGE_PREFIX = "app_plugin_storage_v1";
const MAX_STORAGE_VALUE_BYTES = 64 * 1024;
const HTTP_TIMEOUT_MS = 15_000;
const MAX_HTTP_RESPONSE_CHARS = 1_000_000;

function storageKeyOf(pluginId: string, key: string): string {
  return `${STORAGE_PREFIX}:${pluginId}:${key}`;
}

function settingsKeyOf(pluginId: string, key: string): string {
  return `plugin_setting:${pluginId}:${key}`;
}

/**
 * 读取响应文本并限制最大字符数：优先用 body.getReader() 流式解码，
 * 累计超过上限立即 reader.cancel() 并返回截断结果（避免整包进内存）；
 * 无 body / 无 getReader 时回退 res.text() 后截断。
 */
async function readResponseTextLimited(res: Response, maxChars: number): Promise<string> {
  const body = res.body as
    { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } | null | undefined;
  if (!body || typeof body.getReader !== "function") {
    let text = await res.text();
    if (text.length > maxChars) text = text.slice(0, maxChars);
    return text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let out = "";
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        out += decoder.decode(chunk, { stream: true });
        if (out.length > maxChars) {
          out = out.slice(0, maxChars);
          truncated = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
    }
    if (!truncated) out += decoder.decode();
  } finally {
    if (typeof reader.releaseLock === "function") {
      try {
        reader.releaseLock();
      } catch {
        // 流仍处于读取态时 releaseLock 可能抛错：忽略
      }
    }
  }
  return out;
}

function assertKey(kind: string, key: string): void {
  if (typeof key !== "string" || !KEY_RE.test(key)) {
    throw new Error(`插件${kind} key 非法：${String(key)}`);
  }
}

function localStorageOrNull(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function httpFailure(err: unknown, aborted: boolean): Error {
  if (aborted || (err instanceof Error && err.name === "AbortError")) {
    return new Error(`插件 HTTP 请求超时（${HTTP_TIMEOUT_MS / 1000} 秒）`);
  }
  const message = err instanceof Error ? err.message : String(err);
  return new Error(`插件 HTTP 请求失败：${message}`);
}

/**
 * 构造插件宿主上下文。enforce 缺省 false：所有能力直接放行（内置插件）；
 * enforce 为 true 时未声明对应权限调用即抛 `插件「id」未声明权限：<perm>`。
 */
export function buildPluginHostContext(
  manifest: PluginManifestV2,
  opts?: { enforce?: boolean }
): PluginHostContext {
  const enforce = opts?.enforce ?? false;

  const requirePerm = (perm: PluginPermission): void => {
    if (enforce && !hasPermission(manifest, perm)) {
      throw new Error(`插件「${manifest.id}」未声明权限：${perm}`);
    }
  };

  return {
    notify(message: string): void {
      requirePerm("notify");
      showToast("info", message);
    },

    navigate(panelId: string): void {
      requirePerm("navigate");
      if (isPanelId(panelId)) {
        useNavStore.getState().navigate(panelId);
      }
    },

    storage: {
      get(key: string): string | null {
        requirePerm("storage");
        assertKey("存储", key);
        return localStorageOrNull()?.getItem(storageKeyOf(manifest.id, key)) ?? null;
      },
      set(key: string, value: string): void {
        requirePerm("storage");
        assertKey("存储", key);
        if (typeof value !== "string") {
          throw new Error("插件存储的值必须是字符串");
        }
        if (new TextEncoder().encode(value).length > MAX_STORAGE_VALUE_BYTES) {
          throw new Error("插件存储的值超过 64KB 限制");
        }
        const store = localStorageOrNull();
        if (store === null) throw new Error("本地存储不可用");
        store.setItem(storageKeyOf(manifest.id, key), value);
      },
      remove(key: string): void {
        requirePerm("storage");
        assertKey("存储", key);
        localStorageOrNull()?.removeItem(storageKeyOf(manifest.id, key));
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
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
        try {
          let res: Response;
          try {
            res = await fetch(url, { ...init, redirect: "manual", signal: controller.signal });
          } catch (err) {
            throw httpFailure(err, controller.signal.aborted);
          }
          if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
            throw new Error("插件 HTTP 请求不允许重定向");
          }
          let text: string;
          try {
            text = await readResponseTextLimited(res, MAX_HTTP_RESPONSE_CHARS);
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
        return dbGetSetting(settingsKeyOf(manifest.id, key));
      },
      async set(key: string, value: string): Promise<void> {
        requirePerm("settings");
        assertKey("设置", key);
        if (typeof value !== "string") {
          throw new Error("插件设置的值必须是字符串");
        }
        await dbSaveSetting(settingsKeyOf(manifest.id, key), value);
      },
    },
  };
}
