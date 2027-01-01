// plugins/v3/sandbox.ts — v3 UI 半沙箱宿主（srcdoc iframe + postMessage 能力 RPC 白名单）。
//
// 宿主侧职责：
//   1. 用 buildSandboxSrcdoc 造 srcdoc，`sandbox="allow-scripts"` 挂进容器（opaque origin）；
//   2. 等 iframe `ready`（收集 contributions：panels / settingsPages / commands）；
//   3. 按 manifest.permissions 逐条裁决沙箱回传的每一条请求：
//        · rpc      → authorizeKernelCall（kernel:<ns> / kernel:<ns>.read）→ kernel.rpc(...)
//        · host     → 精确 host:* 令牌 → PanelHostApi 安全子集
//        · storage  → storage:kv → kernel `plugins/kvGet|kvSet|kvDelete|kvList`
//        · settings → settings:kv → kernel `presets/getSetting|putSetting`（键 `plugin:<id>:<key>`）
//        · net      → net:fetch:<origin>（仅 https）→ 可注入 netFetch（默认主窗口 fetch，15s、不跟重定向、截断 1,000,000 字符）
//        · notify / navigate → ui:notify / ui:navigate
//      越权请求一律回 `{ok:false,error:{code:"permission/denied"}}` 且写审计（action:"permission-deny"）。
//   4. unmount：发 dispose、移除 iframe、结束 pending。
//
// 可测性（S10）：`frameFactory` 可注入假 iframe（捕获宿主→沙箱消息、模拟沙箱→宿主消息），
// jsdom 下不依赖真 iframe 渲染（WebView2 真渲染属验收真窗口冒烟，见报告「未验证」）。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import type { PanelHostApi } from "@/host/types";
import { createAuditTrail, type PluginAuditTrail } from "./audit";
import { buildSandboxSrcdoc, mcpluginEntryUrl, SANDBOX_IFRAME_SANDBOX } from "./iframe";
import {
  authorizeKernelCall,
  authorizeNetFetch,
  resolveHostCapability,
  type KernelAccessDecision,
} from "./permissions";
import {
  makeDisposeMessage,
  makeEventMessage,
  makeInitMessage,
  makeResultError,
  makeResultOk,
  parseSandboxMessage,
  type SandboxContributions,
  type SandboxStorageRequest,
  type SandboxSettingsRequest,
  type SandboxNetRequest,
  type SandboxHostRequest,
} from "./protocol";
import type { V3Manifest } from "./manifest";

export interface SandboxFrame {
  postMessage(message: unknown): void;
  remove(): void;
}

export interface SandboxFrameOptions {
  srcdoc: string;
  sandbox: string;
  title: string;
  container: HTMLElement;
  className?: string | undefined;
}

export interface SandboxFrameFactory {
  create(opts: SandboxFrameOptions, onMessage: (data: unknown) => void): SandboxFrame;
}

/** 默认真实 DOM 实现：`<iframe sandbox="allow-scripts" srcdoc=...>` + window message 监听（校验 ev.source）。 */
export function createDomSandboxFrameFactory(win?: Window): SandboxFrameFactory {
  return {
    create(opts, onMessage) {
      const targetWindow = win ?? (typeof window !== "undefined" ? window : null);
      const doc = opts.container.ownerDocument;
      const iframe = doc.createElement("iframe");
      iframe.setAttribute("sandbox", opts.sandbox);
      iframe.setAttribute("srcdoc", opts.srcdoc);
      iframe.setAttribute("title", opts.title);
      if (opts.className !== undefined) iframe.className = opts.className;
      iframe.style.border = "0";
      iframe.style.width = "100%";
      iframe.style.height = "100%";
      opts.container.appendChild(iframe);
      const listener = (ev: MessageEvent): void => {
        if (ev.source !== iframe.contentWindow) return;
        onMessage(ev.data);
      };
      targetWindow?.addEventListener("message", listener);
      return {
        postMessage(message) {
          try {
            iframe.contentWindow?.postMessage(message, "*");
          } catch {
            // iframe 已销毁：忽略
          }
        },
        remove() {
          targetWindow?.removeEventListener("message", listener);
          iframe.remove();
        },
      };
    },
  };
}

export interface SandboxReadyInfo {
  contributions: SandboxContributions;
  error?: string;
}

export type SandboxSessionStatus = "loading" | "active" | "failed" | "disposed";

export interface SandboxSession {
  pluginId: string;
  /** ready 消息到达时 resolve（带 contributions；引导失败时带 error）。 */
  ready: Promise<SandboxReadyInfo>;
  status(): SandboxSessionStatus;
  /** 宿主 → 沙箱事件（如主题变化、外部事件）。 */
  sendEvent(event: string, payload?: JsonValue): void;
  unmount(): void;
}

export interface V3SandboxPlugin {
  id: string;
  manifest: V3Manifest;
  /** UI 入口（插件目录相对，如 `ui/index.js`）。缺省取 manifest.ui.entry。 */
  entry?: string;
  /** 内联入口源码（blob 回退；只在测试/无 mcplugin 协议时使用）。 */
  entrySource?: string;
  /** 优先用 mcplugin 协议 URL（默认 true）；false 或给了 entrySource 时走 blob 回退。 */
  preferMcplugin?: boolean;
}

export interface NetFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface NetFetchResult {
  status: number;
  body: string;
  truncated: boolean;
}

export type NetFetchImpl = (url: string, init?: NetFetchInit) => Promise<NetFetchResult>;

export interface SandboxHostDeps {
  kernel: KernelClient;
  host?: PanelHostApi | undefined;
  navigate?: ((hash: string) => void) | undefined;
  audit?: PluginAuditTrail | undefined;
  frameFactory?: SandboxFrameFactory | undefined;
  netFetch?: NetFetchImpl | undefined;
  toast?: ((message: string) => void) | undefined;
  locale?: string | undefined;
  frameClassName?: string | undefined;
}

const NET_TIMEOUT_MS = 15_000;
const NET_MAX_RESPONSE_CHARS = 1_000_000;

/** 默认 netFetch：浏览器 fetch；https 仅由 authorizeNetFetch 把关；15s 超时、不跟重定向、响应截断 1,000,000 字符。 */
export async function defaultNetFetch(url: string, init?: NetFetchInit): Promise<NetFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NET_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(url, { ...init, redirect: "manual", signal: controller.signal });
    } catch (err) {
      throw new Error(`net.fetch 失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      throw new Error("net.fetch 不允许重定向");
    }
    let body: string;
    try {
      body = await res.text();
    } catch (err) {
      throw new Error(
        `net.fetch 读取响应失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
    const truncated = body.length > NET_MAX_RESPONSE_CHARS;
    return {
      status: res.status,
      body: truncated ? body.slice(0, NET_MAX_RESPONSE_CHARS) : body,
      truncated,
    };
  } finally {
    clearTimeout(timer);
  }
}

interface NormalizedError {
  code: string;
  message: string;
  details?: JsonValue;
}

function normalizeError(err: unknown): NormalizedError {
  if (typeof err === "object" && err !== null) {
    const rec = err as { code?: unknown; message?: unknown; details?: unknown };
    const code = typeof rec.code === "string" && rec.code !== "" ? rec.code : "sandbox/error";
    const message =
      typeof rec.message === "string" && rec.message !== ""
        ? rec.message
        : err instanceof Error
          ? err.message
          : String(err);
    if (rec.details !== undefined && rec.details !== null) {
      return { code, message, details: rec.details as JsonValue };
    }
    return { code, message };
  }
  return { code: "sandbox/error", message: String(err) };
}

function asJsonValue(value: unknown): JsonValue {
  if (value === undefined) return null;
  return value as JsonValue;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 从 host 请求的 `args.args` 取位置参数数组（非数组 → []）。 */
function positionalArgs(req: SandboxHostRequest): unknown[] {
  const raw = req.args?.["args"];
  return Array.isArray(raw) ? (raw as unknown[]) : [];
}

export class V3SandboxHost {
  private readonly kernel: KernelClient;
  private readonly host: PanelHostApi | undefined;
  private readonly navigate: ((hash: string) => void) | undefined;
  private readonly audit: PluginAuditTrail;
  private readonly frameFactory: SandboxFrameFactory;
  private readonly netFetch: NetFetchImpl;
  private readonly toast: ((message: string) => void) | undefined;
  private readonly locale: string | undefined;
  private readonly frameClassName: string | undefined;

  constructor(deps: SandboxHostDeps) {
    this.kernel = deps.kernel;
    this.host = deps.host;
    this.navigate = deps.navigate;
    this.audit = deps.audit ?? createAuditTrail();
    this.frameFactory = deps.frameFactory ?? createDomSandboxFrameFactory();
    this.netFetch = deps.netFetch ?? defaultNetFetch;
    this.toast = deps.toast;
    this.locale = deps.locale;
    this.frameClassName = deps.frameClassName;
  }

  /** 审计轨迹（宿主拒绝越权调用时写 permission-deny；面板「开发者」页可读）。 */
  auditTrail(): PluginAuditTrail {
    return this.audit;
  }

  mount(
    plugin: V3SandboxPlugin,
    container: HTMLElement,
    opts?: { panelId?: string }
  ): SandboxSession {
    const manifest = plugin.manifest;
    const permissions = [...manifest.permissions];
    const entry = plugin.entry ?? manifest.ui?.entry ?? "";
    const entryRef =
      plugin.entrySource !== undefined
        ? ({ kind: "blob", source: plugin.entrySource } as const)
        : plugin.preferMcplugin === false
          ? ({ kind: "blob", source: "" } as const)
          : ({ kind: "mcplugin", url: mcpluginEntryUrl(plugin.id, entry) } as const);
    const srcdoc = buildSandboxSrcdoc({
      pluginId: plugin.id,
      entry: entryRef,
      ...(opts?.panelId !== undefined ? { panelId: opts.panelId } : {}),
      ...(this.locale !== undefined ? { locale: this.locale } : {}),
    });

    let status: SandboxSessionStatus = "loading";
    let disposed = false;
    let frame: SandboxFrame | null = null;
    let resolveReady: ((info: SandboxReadyInfo) => void) | null = null;
    const ready = new Promise<SandboxReadyInfo>((resolve) => {
      resolveReady = resolve;
    });

    const auditDeny = (capability: string, detail: Record<string, unknown>): void => {
      this.audit.record({
        pluginId: plugin.id,
        action: "permission-deny",
        detail: { capability, ...detail },
        actor: "system",
      });
    };

    const reply = (callId: string, ok: boolean, value: unknown, error?: NormalizedError): void => {
      if (disposed || frame === null) return;
      frame.postMessage(
        ok
          ? makeResultOk(callId, asJsonValue(value))
          : makeResultError(
              callId,
              error?.code ?? "sandbox/error",
              error?.message ?? "error",
              error?.details
            )
      );
    };

    const handleKernel = async (
      callId: string,
      ns: string,
      method: string,
      args: JsonObject | undefined
    ): Promise<void> => {
      const decision: KernelAccessDecision = authorizeKernelCall(permissions, ns, method);
      if (!decision.allowed) {
        auditDeny(`kernel:${ns}`, {
          ns,
          method,
          reason: decision.reason,
          message: decision.message,
        });
        reply(callId, false, null, { code: "permission/denied", message: decision.message });
        return;
      }
      try {
        const value = await this.kernel.rpc<JsonValue>(ns, method, args ?? {});
        reply(callId, true, value);
      } catch (err) {
        reply(callId, false, null, normalizeError(err));
      }
    };

    const handleHost = async (req: SandboxHostRequest): Promise<void> => {
      const spec = resolveHostCapability(req.capability);
      if (spec === null) {
        auditDeny(req.capability, { capability: req.capability, reason: "unknown-capability" });
        reply(req.callId, false, null, {
          code: "permission/denied",
          message: `未知宿主能力：${req.capability}`,
        });
        return;
      }
      if (!permissions.includes(spec.token)) {
        auditDeny(spec.token, {
          capability: req.capability,
          token: spec.token,
          reason: "not-declared",
        });
        reply(req.callId, false, null, {
          code: "permission/denied",
          message: `插件未声明 ${spec.token} 能力，拒绝 ${req.capability}`,
        });
        return;
      }
      const host = this.host;
      if (host === undefined) {
        reply(req.callId, false, null, { code: "host/unavailable", message: "宿主不可用" });
        return;
      }
      const args = positionalArgs(req);
      try {
        let value: unknown = null;
        switch (spec.method) {
          case "dialog.openFile":
            value = await host.dialog.openFile(
              (args[0] ?? undefined) as Parameters<PanelHostApi["dialog"]["openFile"]>[0]
            );
            break;
          case "window.openSecondary":
            await host.window.openSecondary(
              args[0] as Parameters<PanelHostApi["window"]["openSecondary"]>[0]
            );
            break;
          case "window.closeSelf":
            await host.window.closeSelf();
            break;
          case "clipboard.readText":
            value = await host.clipboard.readText();
            break;
          case "clipboard.writeText":
            await host.clipboard.writeText(String(args[0] ?? ""));
            break;
          case "opener.openUrl":
            await host.opener.openUrl(String(args[0] ?? ""));
            break;
          case "opener.revealPath":
            await host.opener.revealPath(String(args[0] ?? ""));
            break;
          case "notify.notify":
            await host.notify.notify(String(args[0] ?? ""), String(args[1] ?? ""));
            break;
          default:
            throw Object.assign(new Error(`未实现的宿主能力：${req.capability}`), {
              code: "host/unavailable",
            });
        }
        reply(req.callId, true, value);
      } catch (err) {
        reply(req.callId, false, null, normalizeError(err));
      }
    };

    const handleStorage = async (req: SandboxStorageRequest): Promise<void> => {
      if (!permissions.includes("storage:kv")) {
        auditDeny("storage:kv", { op: req.op, reason: "not-declared" });
        reply(req.callId, false, null, {
          code: "permission/denied",
          message: "插件未声明 storage:kv 能力",
        });
        return;
      }
      try {
        let value: unknown = null;
        switch (req.op) {
          case "get":
            value = await this.kernel.rpc<JsonValue>("plugins", "kvGet", {
              id: plugin.id,
              key: req.key ?? "",
            });
            break;
          case "set":
            value = await this.kernel.rpc<JsonValue>("plugins", "kvSet", {
              id: plugin.id,
              key: req.key ?? "",
              value: req.value ?? "",
            });
            break;
          case "delete":
            value = await this.kernel.rpc<JsonValue>("plugins", "kvDelete", {
              id: plugin.id,
              key: req.key ?? "",
            });
            break;
          case "list": {
            const res = await this.kernel.rpc<JsonValue>("plugins", "kvList", { id: plugin.id });
            value = isRecord(res) && Array.isArray(res["keys"]) ? (res["keys"] as JsonValue) : [];
            break;
          }
        }
        reply(req.callId, true, value);
      } catch (err) {
        reply(req.callId, false, null, normalizeError(err));
      }
    };

    const settingsKeyOf = (key: string): string => `plugin:${plugin.id}:${key}`;

    const handleSettings = async (req: SandboxSettingsRequest): Promise<void> => {
      if (!permissions.includes("settings:kv")) {
        auditDeny("settings:kv", { op: req.op, reason: "not-declared" });
        reply(req.callId, false, null, {
          code: "permission/denied",
          message: "插件未声明 settings:kv 能力",
        });
        return;
      }
      try {
        if (req.op === "get") {
          const res = await this.kernel.rpc<JsonValue>("presets", "getSetting", {
            key: settingsKeyOf(req.key),
          });
          const value = isRecord(res) && typeof res["value"] === "string" ? res["value"] : "";
          reply(req.callId, true, value);
        } else {
          const res = await this.kernel.rpc<JsonValue>("presets", "putSetting", {
            key: settingsKeyOf(req.key),
            value: req.value ?? "",
          });
          reply(req.callId, true, res);
        }
      } catch (err) {
        reply(req.callId, false, null, normalizeError(err));
      }
    };

    const handleNet = async (req: SandboxNetRequest): Promise<void> => {
      const decision = authorizeNetFetch(permissions, req.url);
      if (!decision.allowed) {
        auditDeny(decision.origin !== null ? `net:fetch:${decision.origin}` : "net:fetch", {
          url: req.url,
          reason: "not-declared",
          message: decision.message,
        });
        reply(req.callId, false, null, { code: "permission/denied", message: decision.message });
        return;
      }
      this.audit.record({
        pluginId: plugin.id,
        action: "net-fetch",
        detail: { origin: decision.origin, url: req.url, method: req.init?.method ?? "GET" },
        actor: "system",
      });
      try {
        const res = await this.netFetch(req.url, req.init);
        reply(req.callId, true, { status: res.status, body: res.body, truncated: res.truncated });
      } catch (err) {
        reply(req.callId, false, null, normalizeError(err));
      }
    };

    const handleMessage = (data: unknown): void => {
      if (disposed) return;
      const msg = parseSandboxMessage(data);
      if (msg === null) return;
      switch (msg.type) {
        case "ready": {
          if (status === "loading") {
            if (msg.error !== undefined) {
              status = "failed";
              resolveReady?.({
                contributions: msg.contributions ?? { panels: [], settingsPages: [], commands: [] },
                error: msg.error,
              });
            } else {
              status = "active";
              resolveReady?.({
                contributions: msg.contributions ?? { panels: [], settingsPages: [], commands: [] },
              });
            }
          }
          break;
        }
        case "rpc":
          void handleKernel(msg.callId, msg.ns, msg.method, msg.args);
          break;
        case "host":
          void handleHost(msg);
          break;
        case "storage":
          void handleStorage(msg);
          break;
        case "settings":
          void handleSettings(msg);
          break;
        case "net":
          void handleNet(msg);
          break;
        case "notify":
          if (permissions.includes("ui:notify")) this.toast?.(msg.message);
          else auditDeny("ui:notify", { reason: "not-declared" });
          break;
        case "navigate":
          if (permissions.includes("ui:navigate")) this.navigate?.(msg.hash);
          else auditDeny("ui:navigate", { reason: "not-declared" });
          break;
        case "log":
          // 沙箱日志不落盘（避免日志注入）；仅保留协议兼容
          break;
      }
    };

    frame = this.frameFactory.create(
      {
        srcdoc,
        sandbox: SANDBOX_IFRAME_SANDBOX,
        title: `plugin:${plugin.id}`,
        container,
        className: this.frameClassName,
      },
      handleMessage
    );

    // 发 init（权限清单交给沙箱侧只是提示；真正裁决在宿主）。
    frame.postMessage(
      makeInitMessage({
        pluginId: plugin.id,
        permissions,
        ...(opts?.panelId !== undefined ? { panelId: opts.panelId } : {}),
        ...(this.locale !== undefined ? { locale: this.locale } : {}),
      })
    );

    const session: SandboxSession = {
      pluginId: plugin.id,
      ready,
      status: () => status,
      sendEvent: (event, payload) => {
        if (disposed || frame === null) return;
        frame.postMessage(makeEventMessage(event, payload));
      },
      unmount: () => {
        if (disposed) return;
        disposed = true;
        status = "disposed";
        try {
          frame?.postMessage(makeDisposeMessage());
        } catch {
          // 忽略
        }
        frame?.remove();
        resolveReady?.({
          contributions: { panels: [], settingsPages: [], commands: [] },
          error: "disposed",
        });
      },
    };
    return session;
  }
}
