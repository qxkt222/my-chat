// plugins/v3/audit.ts — 插件审计轨迹（前端侧）。
//
// 背景（契约对账，见报告「需要主代理决策」）：
//   · 内核域 `mychat_plugin_audit` 由 kernel-plugins / kernel-scripts 写；其写入方法 `recordAudit`
//     在契约里明确是**非 Remote**（plugins/recordAudit 走 RPC 被网关拒，kernel-tests 已钉住），
//     因此 v3 UI 半沙箱里「未声明 ns 被拒」的 permission-deny 在 0.6.0 **没有**可调用的内核写接口。
//   · 本模块提供可注入的 `PluginAuditTrail`：沙箱宿主拒绝越权调用时一律 `record({action:'permission-deny'})`，
//     轨迹进内存环形（默认 ≤5000，与内核审计环同量级）+ 可选持久化 sink（NDJSON 追加）。
//   · 面板「开发者」页同时展示内核审计（`plugins/listAudit`）与本前端轨迹；后续若内核开放 Remote 写审计入口，
//     只需把 sink 换成 RPC 桥，沙箱侧无需改动。

export type PluginAuditAction =
  "install" | "enable" | "disable" | "uninstall" | "update" | "permission-deny" | "net-fetch";

export const PLUGIN_AUDIT_ACTIONS: readonly PluginAuditAction[] = [
  "install",
  "enable",
  "disable",
  "uninstall",
  "update",
  "permission-deny",
  "net-fetch",
];

export interface PluginAuditEntry {
  id: string;
  ts: string;
  pluginId: string;
  action: PluginAuditAction;
  detail?: Record<string, unknown>;
  actor: "user" | "system";
}

export type PluginAuditInput = Omit<PluginAuditEntry, "id" | "ts"> & { id?: string; ts?: string };

export interface PluginAuditSink {
  record(entry: PluginAuditEntry): void | Promise<void>;
}

export interface PluginAuditTrail {
  record(input: PluginAuditInput): PluginAuditEntry;
  list(options?: {
    limit?: number;
    pluginId?: string;
    action?: PluginAuditAction;
  }): PluginAuditEntry[];
  clear(): void;
  subscribe(fn: () => void): () => void;
}

export interface AuditTrailOptions {
  limit?: number;
  now?: () => Date;
  sink?: PluginAuditSink;
  /** id 随机段（测试可注入确定性值）。 */
  randomId?: () => string;
}

function randomHex6(): string {
  let out = "";
  for (let i = 0; i < 6; i += 1) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

function makeId(date: Date, randomId: () => string): string {
  const ms = String(date.getTime()).padStart(14, "0");
  return `pa-${ms}-${randomId()}`;
}

/** 内存环形审计轨迹（新→旧由 list 返回）；可选 sink 持久化（失败不影响调用方）。 */
export function createAuditTrail(options: AuditTrailOptions = {}): PluginAuditTrail {
  const limit = Math.max(1, Math.min(5000, options.limit ?? 5000));
  const now = options.now ?? (() => new Date());
  const randomId = options.randomId ?? randomHex6;
  const sink = options.sink;
  const entries: PluginAuditEntry[] = [];
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const fn of listeners) fn();
  };

  return {
    record(input) {
      const date = input.ts !== undefined ? new Date(input.ts) : now();
      const at = Number.isNaN(date.getTime()) ? now() : date;
      const entry: PluginAuditEntry = {
        id: input.id ?? makeId(at, randomId),
        ts: at.toISOString(),
        pluginId: input.pluginId,
        action: input.action,
        actor: input.actor,
        ...(input.detail !== undefined ? { detail: input.detail } : {}),
      };
      entries.push(entry);
      if (entries.length > limit) entries.splice(0, entries.length - limit);
      if (sink !== undefined) {
        try {
          const result = sink.record({ ...entry });
          if (result instanceof Promise) result.catch(() => undefined);
        } catch {
          // 审计持久化失败不得影响被审计操作
        }
      }
      notify();
      return entry;
    },
    list(opts = {}) {
      const limitN = Math.max(1, Math.min(5000, opts.limit ?? 100));
      const out: PluginAuditEntry[] = [];
      for (let i = entries.length - 1; i >= 0 && out.length < limitN; i -= 1) {
        const e = entries[i];
        if (e === undefined) continue;
        if (opts.pluginId !== undefined && e.pluginId !== opts.pluginId) continue;
        if (opts.action !== undefined && e.action !== opts.action) continue;
        out.push({ ...e });
      }
      return out;
    },
    clear() {
      entries.length = 0;
      notify();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/**
 * NDJSON 追加 sink：`push(line)` 由调用方决定落盘方式（host.fs 追加、测试收集数组等）。
 * 每行一条 JSON；line 不含换行。
 */
export function createLineAuditSink(push: (line: string) => void | Promise<void>): PluginAuditSink {
  return {
    record(entry) {
      const line = JSON.stringify(entry);
      return push(line);
    },
  };
}

export interface AppendFileLike {
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
}

/**
 * 基于宿主文件接口的 NDJSON 追加 sink（best-effort）：读旧内容 → 追加一行 → 写回；
 * 串行排队避免并发覆盖；任何失败吞掉（审计不得阻塞插件调用）。
 */
export function createFileAuditSink(fs: AppendFileLike, path: string): PluginAuditSink {
  let queue: Promise<void> = Promise.resolve();
  return {
    record(entry) {
      queue = queue
        .then(
          async () => {
            let existing = "";
            try {
              existing = await fs.readText(path);
            } catch {
              existing = "";
            }
            const next = existing.endsWith("\n") || existing === "" ? existing : `${existing}\n`;
            await fs.writeText(path, `${next}${JSON.stringify(entry)}\n`);
          },
          () => undefined
        )
        .catch(() => undefined);
      return queue;
    },
  };
}
