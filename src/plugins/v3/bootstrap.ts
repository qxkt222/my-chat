// plugins/v3/bootstrap.ts — v3 sandbox iframe 内运行的客户端引导（沙箱侧）。
//
// 约束：本函数会被 `Function.prototype.toString()` 原样嵌进 iframe 的 `srcdoc` 里执行，
// 因此函数体必须**完全自包含**（不引用模块作用域的任何标识符 / import / 顶层常量），
// 只通过参数 `env` 触达 iframe 全局（parent / document / URL / Blob / importModule）。
// 测试可直接 import 并以桩 env 运行它（S10 协议单元测试的沙箱侧）。
//
// 沙箱内拿到的是 RPC 代理（不是真 KernelClient / HostApi）：每次调用都 postMessage 回宿主，
// 宿主按 manifest.permissions 白名单裁决（src/plugins/v3/sandbox.ts）。沙箱内没有任何直连网络/文件/宿主能力。

export interface SandboxBootEntryMcplugin {
  kind: "mcplugin";
  url: string;
}

export interface SandboxBootEntryBlob {
  kind: "blob";
  source: string;
}

export interface SandboxBoot {
  pluginId: string;
  entry: SandboxBootEntryMcplugin | SandboxBootEntryBlob;
}

export interface SandboxMessageEvent {
  source: unknown;
  data: unknown;
}

export interface SandboxElementLike {
  innerHTML: string;
  textContent?: string | null;
  appendChild?(node: unknown): void;
}

export interface SandboxEnv {
  parent: { postMessage(message: unknown, targetOrigin: string): void };
  addEventListener(type: "message", listener: (ev: SandboxMessageEvent) => void): void;
  document: { getElementById(id: string): SandboxElementLike | null };
  URL: { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void };
  Blob: new (parts: BlobPart[], options?: { type?: string }) => Blob;
  importModule(url: string): Promise<unknown>;
  /** 把 `{ register(plugin) }` 挂到 iframe 全局 `window.__MYCHAT_PLUGIN_V3__`（入口可调它注册）。 */
  setGlobalRegister(register: (plugin: unknown) => void): void;
}

/**
 * 沙箱客户端引导：等 `init` → 动态 import 入口 → 调 activate → 回 `ready`（带 contributions）→ 挂载首个面板。
 * 自包含纯函数（见文件头约束）；返回的 Promise 在消息监听装好后即 resolve（不阻塞宿主）。
 */
export async function sandboxBootstrap(boot: SandboxBoot, env: SandboxEnv): Promise<void> {
  const PROTO = "mychat-plugin-v3";
  let seq = 0;
  const pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void }
  >();
  const listeners: Record<string, Array<(payload: unknown) => void>> = {};
  let plugin: Record<string, unknown> | null = null;
  let started = false;
  let registered: unknown = null;

  function errText(err: unknown): string {
    if (err && typeof err === "object" && "message" in err)
      return String((err as { message: unknown }).message);
    return String(err);
  }

  function send(msg: Record<string, unknown>): void {
    env.parent.postMessage(msg, "*");
  }

  function log(level: string, message: string): void {
    send({ __mychat: PROTO, type: "log", level, message });
  }

  function call(type: string, payload: Record<string, unknown>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      seq += 1;
      const callId = "c" + String(seq);
      pending.set(callId, { resolve, reject });
      const msg: Record<string, unknown> = { __mychat: PROTO, type, callId };
      const keys = Object.keys(payload);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i] as string;
        msg[key] = payload[key];
      }
      send(msg);
    });
  }

  env.setGlobalRegister((p: unknown) => {
    registered = p;
  });

  function makeKernel(): Record<string, unknown> {
    return {
      rpc: (ns: string, method: string, args?: Record<string, unknown>): Promise<unknown> =>
        call("rpc", { ns, method, args: args === undefined ? {} : args }),
      stream: (): never => {
        throw new Error("kernel.stream is not available inside the v3 sandbox");
      },
      events: (): Record<string, unknown> => {
        return {
          [Symbol.asyncIterator]: (): Record<string, unknown> => ({
            next: (): Promise<{ done: boolean; value: undefined }> =>
              Promise.resolve({ done: true, value: undefined }),
          }),
        };
      },
      status: (): Record<string, unknown> => ({
        state: "ready",
        version: "",
        dshVersion: "",
        latencyMs: null,
        generation: 0,
      }),
      subscribeStatus: (): (() => void) => () => undefined,
    };
  }

  function hostCall(capability: string, args: unknown[]): Promise<unknown> {
    return call("host", { capability, args: { args } });
  }

  function makeHost(): Record<string, unknown> {
    return {
      dialog: {
        openFile: (options?: unknown): Promise<unknown> =>
          hostCall("host:dialog.openFile", options === undefined ? [] : [options]),
      },
      window: {
        openSecondary: (options: unknown): Promise<unknown> =>
          hostCall("host:window.openSecondary", [options]),
        closeSelf: (): Promise<unknown> => hostCall("host:window.closeSelf", []),
      },
      clipboard: {
        readText: (): Promise<unknown> => hostCall("host:clipboard.readText", []),
        writeText: (text: string): Promise<unknown> => hostCall("host:clipboard.writeText", [text]),
      },
      opener: {
        openUrl: (url: string): Promise<unknown> => hostCall("host:opener.openUrl", [url]),
        revealPath: (path: string): Promise<unknown> => hostCall("host:opener.revealPath", [path]),
      },
      notify: {
        notify: (title: string, body: string): Promise<unknown> =>
          hostCall("host:notify.notify", [title, body]),
      },
      storage: {
        get: (key: string): Promise<unknown> => call("storage", { op: "get", key }),
        set: (key: string, value: string): Promise<unknown> =>
          call("storage", { op: "set", key, value }),
        delete: (key: string): Promise<unknown> => call("storage", { op: "delete", key }),
        list: (): Promise<unknown> => call("storage", { op: "list" }),
      },
      settings: {
        get: (key: string): Promise<unknown> => call("settings", { op: "get", key }),
        set: (key: string, value: string): Promise<unknown> =>
          call("settings", { op: "set", key, value }),
      },
      net: {
        fetch: (url: string, init?: Record<string, unknown>): Promise<unknown> =>
          call("net", { url, init }),
      },
      ui: {
        notify: (message: string): void => {
          send({ __mychat: PROTO, type: "notify", message: String(message) });
        },
        navigate: (hash: string): void => {
          send({ __mychat: PROTO, type: "navigate", hash: String(hash) });
        },
      },
    };
  }

  function baseProps(
    init: Record<string, unknown>,
    kernel: Record<string, unknown>,
    host: Record<string, unknown>,
    panelId: string
  ): Record<string, unknown> {
    return {
      panelId,
      params:
        typeof URLSearchParams === "function"
          ? new URLSearchParams(typeof init["query"] === "string" ? init["query"] : "")
          : null,
      navigate: (host["ui"] as Record<string, unknown>)["navigate"],
      host,
      kernel,
      i18n: {
        t: (key: string): string => key,
        locale: typeof init["locale"] === "string" ? init["locale"] : "zh-CN",
      },
      events: {
        on: (name: string, fn: (payload: unknown) => void): (() => void) => {
          const list = listeners[name] ?? (listeners[name] = []);
          list.push(fn);
          return () => {
            const idx = list.indexOf(fn);
            if (idx >= 0) list.splice(idx, 1);
          };
        },
        off: (name: string, fn: (payload: unknown) => void): void => {
          const list = listeners[name];
          if (!list) return;
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        },
        emit: (name: string, payload: unknown): void => {
          send({
            __mychat: PROTO,
            type: "event",
            event: name,
            payload: payload === undefined ? null : payload,
          });
        },
      },
    };
  }

  async function start(init: Record<string, unknown>): Promise<void> {
    if (started) return;
    started = true;
    const contributions = {
      panels: [] as string[],
      settingsPages: [] as string[],
      commands: [] as string[],
    };
    let entryUrl: string;
    let revoke: string | null = null;
    if (boot.entry.kind === "mcplugin") {
      entryUrl = boot.entry.url;
    } else {
      const blob = new env.Blob([boot.entry.source], { type: "text/javascript" });
      entryUrl = env.URL.createObjectURL(blob);
      revoke = entryUrl;
    }
    let mod: unknown;
    try {
      mod = await env.importModule(entryUrl);
    } catch (err) {
      log("error", "plugin entry import failed: " + errText(err));
      send({
        __mychat: PROTO,
        type: "ready",
        contributions,
        error: "import-failed: " + errText(err),
      });
      return;
    } finally {
      if (revoke !== null) {
        try {
          env.URL.revokeObjectURL(revoke);
        } catch {
          // revoke 失败无影响
        }
      }
    }
    const exported =
      mod && typeof mod === "object" && "default" in (mod as Record<string, unknown>)
        ? (mod as Record<string, unknown>)["default"]
        : mod;
    const chosen = registered !== null && registered !== undefined ? registered : exported;
    if (!chosen || typeof chosen !== "object") {
      send({
        __mychat: PROTO,
        type: "ready",
        contributions,
        error: "invalid-entry: 入口必须导出插件对象",
      });
      return;
    }
    plugin = chosen as Record<string, unknown>;
    const kernel = makeKernel();
    const host = makeHost();
    try {
      if (typeof plugin["activate"] === "function") {
        await (plugin["activate"] as (ctx: unknown) => unknown).call(plugin, {
          pluginId: boot.pluginId,
          kernel,
          host,
        });
      }
    } catch (err) {
      log("error", "plugin activate failed: " + errText(err));
      send({
        __mychat: PROTO,
        type: "ready",
        contributions,
        error: "activate-failed: " + errText(err),
      });
      return;
    }
    const panels = plugin["panels"];
    if (panels && typeof panels === "object") {
      const panelIds = Object.keys(panels as Record<string, unknown>);
      for (let i = 0; i < panelIds.length; i += 1) contributions.panels.push(panelIds[i] as string);
    }
    const pages = plugin["settingsPages"];
    if (pages && typeof pages === "object") {
      const pageIds = Object.keys(pages as Record<string, unknown>);
      for (let i = 0; i < pageIds.length; i += 1)
        contributions.settingsPages.push(pageIds[i] as string);
    }
    const commands = plugin["commands"];
    if (Array.isArray(commands)) {
      for (let i = 0; i < commands.length; i += 1) {
        const c = commands[i] as Record<string, unknown> | null;
        if (c && typeof c["id"] === "string") contributions.commands.push(c["id"]);
      }
    }
    send({ __mychat: PROTO, type: "ready", contributions });

    if (panels && typeof panels === "object") {
      const panelMap = panels as Record<string, unknown>;
      const wanted = typeof init["panelId"] === "string" ? (init["panelId"] as string) : "";
      const keys = Object.keys(panelMap);
      let panelKey = "";
      if (wanted !== "" && Object.prototype.hasOwnProperty.call(panelMap, wanted))
        panelKey = wanted;
      else if (keys.length > 0) panelKey = keys[0] as string;
      if (panelKey !== "") {
        const root = env.document.getElementById("root");
        const def = panelMap[panelKey] as Record<string, unknown> | null;
        if (root !== null && def && typeof def === "object") {
          const props = baseProps(init, kernel, host, panelKey);
          try {
            if (typeof def["mount"] === "function") {
              await (def["mount"] as (el: unknown, p: unknown) => unknown).call(def, root, props);
            } else if (typeof def["default"] === "function") {
              const out = (def["default"] as (p: unknown) => unknown).call(def, props);
              if (typeof out === "string") root.innerHTML = out;
              else if (out && typeof out === "object" && typeof root.appendChild === "function")
                root.appendChild(out);
            }
          } catch (err) {
            log("error", "plugin panel mount failed: " + errText(err));
          }
        }
      }
    }
  }

  env.addEventListener("message", (ev: SandboxMessageEvent): void => {
    if (ev.source !== env.parent) return;
    const data = ev.data;
    if (!data || typeof data !== "object") return;
    const msg = data as Record<string, unknown>;
    if (msg["__mychat"] !== PROTO) return;
    const type = msg["type"];
    if (type === "result") {
      const callId = typeof msg["callId"] === "string" ? msg["callId"] : "";
      const waiter = pending.get(callId);
      if (!waiter) return;
      pending.delete(callId);
      if (msg["ok"] === true) {
        waiter.resolve(msg["value"]);
      } else {
        const rawErr = msg["error"];
        const errObj =
          rawErr && typeof rawErr === "object" ? (rawErr as Record<string, unknown>) : {};
        const error = new Error(
          typeof errObj["message"] === "string" ? errObj["message"] : "sandbox rpc failed"
        );
        (error as { code?: unknown }).code =
          typeof errObj["code"] === "string" ? errObj["code"] : "sandbox/error";
        waiter.reject(error);
      }
    } else if (type === "init") {
      void start(msg);
    } else if (type === "event") {
      const name = typeof msg["event"] === "string" ? msg["event"] : "";
      const list = listeners[name];
      if (list) {
        for (let i = 0; i < list.length; i += 1) {
          try {
            (list[i] as (p: unknown) => void)(msg["payload"]);
          } catch {
            // 事件回调异常不影响沙箱
          }
        }
      }
      if (plugin !== null) {
        const onEvent = plugin["onEvent"];
        if (typeof onEvent === "function") {
          try {
            (onEvent as (n: string, p: unknown) => void).call(plugin, name, msg["payload"]);
          } catch {
            // 同上
          }
        }
      }
    } else if (type === "dispose") {
      if (plugin !== null && typeof plugin["deactivate"] === "function") {
        try {
          (plugin["deactivate"] as () => void).call(plugin);
        } catch {
          // deactivate 异常忽略
        }
      }
    }
  });
}

/** 引导函数源码（嵌进 srcdoc 的原样文本）。 */
export function sandboxBootstrapSource(): string {
  return sandboxBootstrap.toString();
}
