// stores/useTeamStore.ts — 团队工作区的状态
//
// 只做三件事：装配置、发一轮运行、把 `team-stream` 事件翻译成界面状态。
// 编排逻辑全在 Rust：这里不做任何「谁该派给谁」的判断，也不猜子体进度。

import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  StopReason,
  TeamConfig,
  TeamMessage,
  TeamStreamEvent,
  ToolLogEntry,
  WorkerRunRecord,
} from "@/types";
import {
  teamDelete,
  teamDismissPersist,
  teamList,
  teamPromote,
  teamRun,
  teamSave,
} from "@/lib/tauri";
import { teamListMessages, teamSaveMessage } from "@/lib/ipc/team";
import { cancelChat } from "@/lib/ipc/chat-stream";
import { t } from "@/lib/i18n";

export interface PendingProposal {
  workerId: string;
  reason: string;
}

interface TeamState {
  teams: TeamConfig[];
  activeTeamId: string | null;
  /** 当前团队的经理对话。切团队时清空（运行记录不落库）。 */
  messages: TeamMessage[];
  running: boolean;
  /** 正在运行的团队 id；供侧栏/状态栏显示「运行中」徽标。 */
  runningTeamId: string | null;
  requestId: string | null;
  proposals: PendingProposal[];
  error: string | null;
  loaded: boolean;
  /** 历史消息读取中（用于消息区载态，不阻塞发送）。 */
  historyLoading: boolean;

  load: () => Promise<void>;
  loadMessages: (teamId: string) => Promise<void>;
  setActive: (id: string | null) => void;
  createTeam: (name: string) => Promise<TeamConfig>;
  save: (team: TeamConfig) => Promise<void>;
  remove: (id: string) => Promise<void>;
  send: (text: string) => Promise<void>;
  cancel: () => void;
  promote: (workerId: string) => Promise<void>;
  dismissProposal: (workerId: string) => Promise<void>;
  appendEvent: (e: TeamStreamEvent) => void;
  clearMessages: () => void;
}

let unlisten: UnlistenFn | null = null;
let listenPromise: Promise<void> | null = null;
/** 只处理当前这一轮的 request_id，防止上一轮的迟到事件污染界面。 */
let activeRequestId: string | null = null;

/**
 * `requestId:workerId` → 本次派活的 runId。
 *
 * 后端事件的 worker_id 只代表「哪个子体」，不区分「第几次派」，所以前端在
 * worker_start 时生成 runId 并登记，worker_done 时按同一组合取出，精确更新
 * 本轮那张卡片 —— 否则新结果会落到上一轮遗留的 running 卡片上。
 */
const workerRunIds = new Map<string, string>();

function workerKey(requestId: string, workerId: string): string {
  return `${requestId}:${workerId}`;
}

/** 清掉某一轮登记的所有 runId，避免 Map 随运行次数无限增长。 */
function forgetRuns(requestId: string): void {
  const prefix = `${requestId}:`;
  for (const key of workerRunIds.keys()) {
    if (key.startsWith(prefix)) workerRunIds.delete(key);
  }
}

/** 掐断当前这一轮：先让后端停下，再清事件过滤与 runId 登记。 */
function resetRun(requestId: string | null): void {
  if (requestId) {
    cancelChat(requestId);
    forgetRuns(requestId);
  }
  activeRequestId = null;
}

/** 非 completed 的 `done.stop_reason` → 用户可见提示；正常结束返回 null。 */
function stopNotice(reason: StopReason): string | null {
  switch (reason) {
    case "max_steps":
      return t("team.stoppedByStepLimit");
    case "token_budget":
      return t("team.stoppedByBudget");
    case "deadline":
      return t("team.stoppedByTimeout");
    case "loop_capped":
      return t("team.stoppedByLoop");
    default:
      return null;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

/** 历史里的 ISO 时间戳 → 展示用毫秒；解析失败回落到当前时间。 */
function parseCreatedAt(raw: string): number {
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : Date.now();
}

/** 后台写一条历史。失败由 wrapper 吞掉；这里不 await，避免阻塞对话。 */
function persistMessage(teamId: string, role: string, text: string, createdAtMs: number): void {
  if (!text.trim()) return;
  void teamSaveMessage(teamId, role, text, new Date(createdAtMs).toISOString());
}

function emptyTeam(name: string): TeamConfig {
  const id = crypto.randomUUID();
  return {
    id,
    name,
    manager: { model: "", system_prompt: "", temperature: 0.3 },
    workers: [],
    created_at: nowIso(),
    updated_at: nowIso(),
  };
}

export const useTeamStore = create<TeamState>((set, get) => ({
  teams: [],
  activeTeamId: null,
  messages: [],
  running: false,
  runningTeamId: null,
  requestId: null,
  proposals: [],
  error: null,
  loaded: false,
  historyLoading: false,

  load: async () => {
    const teams = await teamList();
    const current = get().activeTeamId;
    const stillExists = current && teams.some((t) => t.id === current);
    const nextActive = stillExists ? current : (teams[0]?.id ?? null);
    set({ teams, loaded: true, activeTeamId: nextActive });
    if (nextActive) void get().loadMessages(nextActive);
  },

  /**
   * 读取某团队的历史消息。命令未就绪时 wrapper 返回空数组，界面保持可用。
   * 运行中不覆盖实时消息；切团队后的迟到结果按 activeTeamId 丢弃。
   */
  loadMessages: async (teamId) => {
    if (get().running) return;
    set({ historyLoading: true });
    const rows = await teamListMessages(teamId);
    if (get().activeTeamId !== teamId || get().running) {
      set({ historyLoading: false });
      return;
    }
    const messages: TeamMessage[] = rows
      .filter((r) => r.content.trim().length > 0)
      .map((r) => ({
        id: crypto.randomUUID(),
        role: r.role === "user" || r.role === "system" ? r.role : "manager",
        text: r.content,
        createdAt: parseCreatedAt(r.created_at),
      }));
    set({ messages, historyLoading: false });
  },

  setActive: (id) => {
    if (id === get().activeTeamId) return;
    // 切团队前先掐断上一轮，否则它的事件还会通过 request_id 过滤写进新列表。
    resetRun(get().requestId);
    set({
      activeTeamId: id,
      messages: [],
      proposals: [],
      error: null,
      running: false,
      runningTeamId: null,
      requestId: null,
    });
    if (id) void get().loadMessages(id);
  },

  createTeam: async (name) => {
    const team = emptyTeam(name);
    await teamSave(team);
    set((s) => ({ teams: [team, ...s.teams], activeTeamId: team.id, messages: [] }));
    return team;
  },

  save: async (team) => {
    const stamped = { ...team, updated_at: nowIso() };
    await teamSave(stamped);
    set((s) => ({
      teams: s.teams.map((t) => (t.id === stamped.id ? stamped : t)),
    }));
  },

  remove: async (id) => {
    await teamDelete(id);
    // 删团队同样要先收掉运行中的那一轮，避免迟到事件落到已清空/别的团队上。
    resetRun(get().requestId);
    const wasActive = get().activeTeamId === id;
    set((s) => {
      const teams = s.teams.filter((t) => t.id !== id);
      const nextActive = s.activeTeamId === id ? (teams[0]?.id ?? null) : s.activeTeamId;
      return {
        teams,
        activeTeamId: nextActive,
        messages: s.activeTeamId === id ? [] : s.messages,
        running: false,
        runningTeamId: null,
        requestId: null,
      };
    });
    const nextId = get().activeTeamId;
    if (wasActive && nextId) void get().loadMessages(nextId);
  },

  send: async (text) => {
    const { activeTeamId, running, messages } = get();
    if (!activeTeamId || running) return;

    const requestId = crypto.randomUUID();
    activeRequestId = requestId;

    const userMsg: TeamMessage = {
      id: crypto.randomUUID(),
      role: "user",
      text,
      createdAt: Date.now(),
    };
    set((s) => ({
      messages: [...s.messages, userMsg],
      running: true,
      runningTeamId: activeTeamId,
      requestId,
      error: null,
    }));
    persistMessage(activeTeamId, "user", text, userMsg.createdAt);

    await ensureListener();

    try {
      await teamRun({
        team_id: activeTeamId,
        message: text,
        request_id: requestId,
        history: messages
          // system 是本地运行提示，不属于对话；空的经理占位（只调工具不说话时
          // 会产生）会让部分 OpenAI 兼容服务 400，一并剔掉。
          .filter((m) => (m.role === "user" || m.role === "manager") && m.text.trim())
          .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.text })),
      });
    } catch (e) {
      set({ running: false, runningTeamId: null, requestId: null, error: String(e) });
      activeRequestId = null;
    }
  },

  cancel: () => {
    const id = get().requestId;
    if (!id) return;
    resetRun(id);
    set({ running: false, runningTeamId: null, requestId: null });
  },

  promote: async (workerId) => {
    const teamId = get().activeTeamId;
    if (!teamId) return;
    await teamPromote(teamId, workerId);
    set((s) => ({ proposals: s.proposals.filter((p) => p.workerId !== workerId) }));
    await get().load();
  },

  dismissProposal: async (workerId) => {
    const teamId = get().activeTeamId;
    if (!teamId) return;
    await teamDismissPersist(teamId, workerId);
    set((s) => ({ proposals: s.proposals.filter((p) => p.workerId !== workerId) }));
  },

  appendEvent: (e) => {
    if (e.request_id !== activeRequestId) return;

    set((s) => {
      switch (e.kind) {
        case "manager_message": {
          if (!e.text.trim()) return s;
          return {
            ...s,
            messages: [
              ...s.messages,
              {
                id: crypto.randomUUID(),
                role: "manager" as const,
                text: e.text,
                createdAt: Date.now(),
              },
            ],
          };
        }
        case "worker_start": {
          // 后端带 run_id 时直接沿用（worker_tool 按它关联）；旧后端不带才由
          // 前端生成，done 时按同一 key 取回。
          const runId = e.run_id ?? crypto.randomUUID();
          workerRunIds.set(workerKey(e.request_id, e.worker_id), runId);
          const record: WorkerRunRecord = {
            runId,
            workerId: e.worker_id,
            name: e.name,
            task: e.task,
            phase: "running",
          };
          return { ...s, messages: attachWorker(s.messages, record) };
        }
        case "worker_done": {
          // 后端带 run_id 时优先用它；否则回落到 start 时登记的组合键。
          const runId = e.run_id ?? workerRunIds.get(workerKey(e.request_id, e.worker_id));
          // 没登记过 start 就不猜，宁可少更新一张卡片也不串到上一轮。
          if (!runId) return s;
          return {
            ...s,
            messages: updateWorker(s.messages, e.worker_id, runId, {
              phase: "done",
              status: e.status,
              summary: e.summary,
              steps: e.steps,
              stopReason: e.stop_reason,
              tokens: e.tokens,
            }),
          };
        }
        case "worker_tool": {
          // 工具日志只是卡片里的明细，不改变 run 的 running/done 状态。
          const messages = applyToolEvent(s.messages, e);
          return messages === s.messages ? s : { ...s, messages };
        }
        case "persist_proposal": {
          if (s.proposals.some((p) => p.workerId === e.worker_id)) return s;
          return { ...s, proposals: [...s.proposals, { workerId: e.worker_id, reason: e.reason }] };
        }
        case "done": {
          const notice = stopNotice(e.stop_reason);
          const base = { ...s, running: false, runningTeamId: null, requestId: null };
          if (!notice) return base;
          // 非正常结束（步数/预算/超时/循环上限）以前对用户完全静默，
          // 这里补一条居中的 system 提示说明为什么停。
          return {
            ...base,
            messages: [
              ...s.messages,
              {
                id: crypto.randomUUID(),
                role: "system" as const,
                text: notice,
                createdAt: Date.now(),
              },
            ],
          };
        }
        case "error": {
          return { ...s, running: false, runningTeamId: null, requestId: null, error: e.message };
        }
        default:
          return s;
      }
    });

    if (e.kind === "done" || e.kind === "error") {
      forgetRuns(e.request_id);
      activeRequestId = null;
    }

    // 经理的正式回复落历史（空白回复在 set 里已被丢弃，这里同样跳过）。
    if (e.kind === "manager_message" && e.text.trim()) {
      const teamId = get().activeTeamId;
      if (teamId) persistMessage(teamId, "manager", e.text, Date.now());
    }
  },

  clearMessages: () => set({ messages: [], proposals: [], error: null }),
}));

/** 把子体记录挂到最后一条经理消息下；没有就补一条空的承载消息。 */
function attachWorker(messages: TeamMessage[], record: WorkerRunRecord): TeamMessage[] {
  const last = messages[messages.length - 1];
  if (last && last.role === "manager") {
    return [...messages.slice(0, -1), { ...last, workers: [...(last.workers ?? []), record] }];
  }
  return [
    ...messages,
    {
      id: crypto.randomUUID(),
      role: "manager" as const,
      text: "",
      createdAt: Date.now(),
      workers: [record],
    },
  ];
}

function updateWorker(
  messages: TeamMessage[],
  workerId: string,
  runId: string,
  patch: Partial<WorkerRunRecord>
): TeamMessage[] {
  let updated = false;
  const next = messages.map((m) => {
    if (!m.workers) return m;
    // runId 精确锁定「这一轮这一次派活」，只靠 workerId 会命中上一轮的遗留卡片。
    const idx = m.workers.findIndex(
      (w) => w.workerId === workerId && w.runId === runId && w.phase === "running"
    );
    if (idx < 0) return m;
    updated = true;
    const workers = m.workers.map((w, i) => (i === idx ? { ...w, ...patch } : w));
    return { ...m, workers };
  });
  return updated ? next : messages;
}

type WorkerToolEvent = Extract<TeamStreamEvent, { kind: "worker_tool" }>;

/**
 * 定位一次运行记录：优先 `run_id` 精确匹配（新后端的关联方式），
 * 找不到再按 `worker_id` 兜底（旧后端没有 run_id 的兼容路径）。
 * 从后往前找，保证命中最新的一次派活。
 */
function findRun(
  messages: TeamMessage[],
  runId: string,
  workerId: string
): { messageIndex: number; workerIndex: number } | null {
  for (let mi = messages.length - 1; mi >= 0; mi--) {
    const workers = messages[mi]?.workers;
    if (!workers) continue;
    for (let wi = workers.length - 1; wi >= 0; wi--) {
      if (workers[wi]?.runId === runId) return { messageIndex: mi, workerIndex: wi };
    }
  }
  for (let mi = messages.length - 1; mi >= 0; mi--) {
    const workers = messages[mi]?.workers;
    if (!workers) continue;
    for (let wi = workers.length - 1; wi >= 0; wi--) {
      if (workers[wi]?.workerId === workerId) return { messageIndex: mi, workerIndex: wi };
    }
  }
  return null;
}

/** 对定位到的运行记录做一次不可变更新；patch 原样返回时整个数组保持不变。 */
function withRunPatch(
  messages: TeamMessage[],
  target: { messageIndex: number; workerIndex: number },
  patch: (w: WorkerRunRecord) => WorkerRunRecord
): TeamMessage[] {
  const msg = messages[target.messageIndex];
  const current = msg?.workers?.[target.workerIndex];
  if (!msg || !msg.workers || !current) return messages;
  const patched = patch(current);
  if (patched === current) return messages;
  const nextWorkers = msg.workers.map((w, i) => (i === target.workerIndex ? patched : w));
  const next = messages.slice();
  next[target.messageIndex] = { ...msg, workers: nextWorkers };
  return next;
}

/**
 * 把一条 `worker_tool` 事件落到对应 run 的 `tools` 上。
 *
 * - start：追加一条未完成的 ToolLogEntry
 * - end：回填最后一条「同工具且还没有结论（ok === undefined）」的记录
 *
 * 乱序（end 先到、start 后到）或匹配不到 run 时静默忽略 —— 工具日志是旁路，
 * 不该因为一条迟到事件就让整个事件处理失败。
 */
function applyToolEvent(messages: TeamMessage[], e: WorkerToolEvent): TeamMessage[] {
  const target = findRun(messages, e.run_id, e.worker_id);
  if (!target) return messages;

  if (e.phase === "start") {
    const entry: ToolLogEntry = {
      id: crypto.randomUUID(),
      tool: e.tool,
      startedAt: Date.now(),
      // exactOptionalPropertyTypes：只有真有值时才写入可选字段
      ...(e.args_preview !== undefined ? { argsPreview: e.args_preview } : {}),
    };
    return withRunPatch(messages, target, (w) => ({
      ...w,
      tools: [...(w.tools ?? []), entry],
    }));
  }

  return withRunPatch(messages, target, (w) => {
    const tools = w.tools;
    if (!tools || tools.length === 0) return w;
    let idx = -1;
    for (let i = tools.length - 1; i >= 0; i--) {
      const tool = tools[i];
      if (tool && tool.tool === e.tool && tool.ok === undefined) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return w;
    const nextTools = tools.map((tool, i) =>
      i === idx
        ? {
            ...tool,
            ...(e.result_preview !== undefined ? { resultPreview: e.result_preview } : {}),
            ...(e.duration_ms !== undefined ? { durationMs: e.duration_ms } : {}),
            ...(e.ok !== undefined ? { ok: e.ok } : {}),
          }
        : tool
    );
    return { ...w, tools: nextTools };
  });
}

async function ensureListener(): Promise<void> {
  if (unlisten) return;
  if (!listenPromise) {
    listenPromise = listen<TeamStreamEvent>("team-stream", (ev) => {
      useTeamStore.getState().appendEvent(ev.payload);
    })
      .then((un) => {
        unlisten = un;
      })
      .catch((e: unknown) => {
        listenPromise = null;
        throw e;
      });
  }
  await listenPromise;
}
