// panels/todo/useTodo.ts — 「待办」tab 控制器（W9-B）：三态 + 内核降级 + 任务/项目/AI 自动化动作编排。
// 视图组件（TodoPanel / TodoSidebar / TaskListView / CalendarView / TaskInspector）只读本 hook 并回调动作。
// 状态派生说明（满足 react-hooks v7 规则 + W8 ref 竞态教训）：
//   · 事件处理器每次渲染重建、闭包读当前 state；不在 render 期读/写 ref，也不在 passive effect 里延迟同步 ref；
//   · effect 里不同步段 setState（先发请求，在回调里落状态）；「加载中/已加载」由 (已落库的 forTask, 当前选中) 派生；
//   · 需要「最新值」的归并一律用函数式 setState（setSelectedId(prev => …)）。

import { useCallback, useEffect, useRef, useState } from "react";
import type { KernelClient, KernelConnState } from "@/kernel/types";
import * as api from "./api";
import { createTodoT } from "./i18n";
import {
  DEFAULT_VIEW,
  formatDateTime,
  fromLocalInputValue,
  isCompleted,
  matchesSmart,
  parseQuickAdd,
  type SmartList,
  type TodoT,
  type TodoView,
} from "./logic";
import type {
  AiRunsResult,
  ChecklistItem,
  Task,
  TaskAiInput,
  TaskCreateInput,
  TaskProject,
  TaskUpdateInput,
  TodoErrorInfo,
} from "./types";
import type { PanelProps } from "../types";

export type DisplayMode = "list" | "calendar";

export interface BootState {
  state: "loading" | "ready" | "error";
  error: TodoErrorInfo | null;
}

export interface AiState {
  state: "idle" | "loading" | "ready" | "error";
  data: AiRunsResult | null;
  error: TodoErrorInfo | null;
}

export interface AiLastRun {
  ok: boolean;
  at: string;
  conversationId: string | null;
  code: string | null;
  error: string | null;
}

export interface TodoController {
  t: TodoT;
  kernelState: KernelConnState;
  kernelUsable: boolean;
  boot: BootState;
  tasks: Task[];
  projects: TaskProject[];
  view: TodoView;
  setView: (view: TodoView) => void;
  displayMode: DisplayMode;
  setDisplayMode: (mode: DisplayMode) => void;
  selectedId: string | null;
  selectedTask: Task | null;
  select: (id: string | null) => void;
  actionError: TodoErrorInfo | null;
  clearActionError: () => void;
  notice: string | null;
  retryBoot: () => void;
  refresh: () => void;
  quickAdd: (text: string, dateOverride: string) => Promise<boolean>;
  toggleComplete: (task: Task) => void;
  deleteTask: (task: Task) => void;
  saveTask: (id: string, patch: TaskUpdateInput) => Promise<boolean>;
  addChecklistItem: (task: Task, text: string) => void;
  toggleChecklistItem: (task: Task, itemId: string) => void;
  removeChecklistItem: (task: Task, itemId: string) => void;
  aiState: AiState;
  aiBusy: boolean;
  aiLastRun: AiLastRun | null;
  saveAi: (taskId: string, ai: TaskAiInput) => Promise<boolean>;
  clearAi: (taskId: string) => void;
  runAiNow: (taskId: string) => void;
  armAi: (taskId: string) => void;
  createProject: (name: string) => Promise<boolean>;
  deleteProject: (id: string) => void;
}

/** 最近一次落库的 todo/aiRuns 结果（按任务 id 打标；当前选中的别的任务 → 视为加载中）。 */
interface AiLoaded {
  forTask: string;
  data: AiRunsResult | null;
  error: TodoErrorInfo | null;
}

const IDLE_AI: AiState = { state: "idle", data: null, error: null };
const LOADING_AI: AiState = { state: "loading", data: null, error: null };

export function useTodo(props: PanelProps): TodoController {
  const { kernel, i18n } = props;
  const t = createTodoT(i18n);

  // ── 内核连接状态（connecting | ready | degraded | down；degraded 仍可用）──
  const [kernelState, setKernelState] = useState<KernelConnState>(() => kernel.status().state);
  useEffect(() => {
    const unsubscribe = kernel.subscribeStatus((s) => {
      setKernelState(s.state);
    });
    return unsubscribe;
  }, [kernel]);
  const kernelUsable = kernelState === "ready" || kernelState === "degraded";

  // ── 状态 ──
  const [boot, setBoot] = useState<BootState>({ state: "loading", error: null });
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<TaskProject[]>([]);
  const [view, setViewState] = useState<TodoView>(DEFAULT_VIEW);
  const [displayMode, setDisplayMode] = useState<DisplayMode>("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<TodoErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [bootTick, setBootTick] = useState(0);
  const [aiLoaded, setAiLoaded] = useState<AiLoaded | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiLastRun, setAiLastRun] = useState<AiLastRun | null>(null);

  // 存活标记：只在 effect（挂载/卸载）里写，异步回调里读（不在 render 期访问）。
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // ── 启动 / 刷新加载：todo/list + todo/listProjects（effect 内不同步段 setState）──
  useEffect(() => {
    if (!kernelUsable) return;
    let alive = true;
    void (async () => {
      try {
        const [list, projectList] = await Promise.all([
          api.listTasks(kernel, {}),
          api.listProjects(kernel),
        ]);
        if (!alive) return;
        setTasks(list.tasks);
        setProjects(projectList);
        setSelectedId((prev) =>
          prev !== null && list.tasks.some((item) => item.id === prev) ? prev : null
        );
        setBoot({ state: "ready", error: null });
      } catch (err) {
        if (!alive) return;
        setBoot({ state: "error", error: api.toTodoError(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, bootTick]);

  // ── 选中任务的 AI 运行记录（有 ai 才拉；任务更新后按 updatedAt 戳重拉）──
  const selectedTask =
    selectedId === null ? null : (tasks.find((item) => item.id === selectedId) ?? null);
  const selectedAiStamp =
    selectedTask === null || selectedTask.ai === null
      ? ""
      : `${selectedTask.id}@${selectedTask.updatedAt}`;
  const selectedHasAi = selectedAiStamp !== "";

  useEffect(() => {
    if (!kernelUsable || selectedId === null || !selectedHasAi) return;
    let alive = true;
    const taskId = selectedId;
    void (async () => {
      try {
        const data = await api.getTaskAiRuns(kernel, taskId, {});
        if (!alive) return;
        setAiLoaded({ forTask: taskId, data, error: null });
      } catch (err) {
        if (!alive) return;
        setAiLoaded({ forTask: taskId, data: null, error: api.toTodoError(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, selectedId, selectedHasAi, selectedAiStamp]);

  // 派生：当前选中任务的 AI 运行记录状态（idle = 无 AI 指令；loading = 还没拿到该任务的结果）。
  let aiState: AiState;
  if (selectedTask === null || selectedTask.ai === null) aiState = IDLE_AI;
  else if (aiLoaded === null || aiLoaded.forTask !== selectedTask.id) aiState = LOADING_AI;
  else if (aiLoaded.error !== null) aiState = { state: "error", data: null, error: aiLoaded.error };
  else aiState = { state: "ready", data: aiLoaded.data, error: null };

  // ── 本地状态归并（函数式更新，不依赖 ref）──
  const applyTask = useCallback((task: Task): void => {
    setTasks((prev) => {
      const idx = prev.findIndex((item) => item.id === task.id);
      if (idx < 0) return [...prev, task];
      const next = [...prev];
      next[idx] = task;
      return next;
    });
  }, []);

  const dropTask = useCallback((id: string): void => {
    setTasks((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const fail = useCallback((err: unknown): void => {
    setActionError(api.toTodoError(err));
  }, []);

  // ── 动作：快速添加 ──
  const quickAdd = async (text: string, dateOverride: string): Promise<boolean> => {
    const raw = text.trim();
    if (raw === "") {
      setActionError({ code: "todo/empty-title", message: "" });
      return false;
    }
    let title = raw;
    let dueAt: string | null = null;
    const override = fromLocalInputValue(dateOverride);
    if (override !== null) {
      dueAt = override;
    } else {
      const parsed = parseQuickAdd(raw, new Date());
      title = parsed.title;
      dueAt = parsed.dueAt === null ? null : parsed.dueAt.toISOString();
    }
    const input: TaskCreateInput =
      dueAt === null ? { title, status: "inbox" } : { title, dueAt, status: "todo" };
    try {
      const created = await api.createTask(kernel, input);
      if (!aliveRef.current) return true;
      applyTask(created);
      setSelectedId(created.id);
      const now = new Date();
      const target: SmartList =
        created.dueAt === null
          ? "inbox"
          : matchesSmart(created, "today", now)
            ? "today"
            : matchesSmart(created, "upcoming", now)
              ? "upcoming"
              : "overdue";
      setViewState({ kind: "smart", list: target });
      setActionError(null);
      setNotice(t("panels.todo.notice.created"));
      return true;
    } catch (err) {
      if (aliveRef.current) fail(err);
      return false;
    }
  };

  // ── 动作：完成 / 重开 ──
  const toggleComplete = (task: Task): void => {
    void (async () => {
      setActionError(null);
      try {
        if (isCompleted(task)) {
          const updated = await api.reopenTask(kernel, task.id);
          if (!aliveRef.current) return;
          applyTask(updated);
          setNotice(t("panels.todo.notice.reopened"));
          return;
        }
        const res = await api.completeTask(kernel, task.id, {});
        if (!aliveRef.current) return;
        applyTask(res.task);
        if (res.nextTask !== null) {
          applyTask(res.nextTask);
          setNotice(
            t("panels.todo.notice.nextOccurrence", { date: formatDateTime(res.nextTask.dueAt) })
          );
        } else if (res.alreadyDone) {
          setNotice(t("panels.todo.notice.alreadyDone"));
        } else {
          setNotice(t("panels.todo.notice.completed"));
        }
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  // ── 动作：删除 ──
  const deleteTask = (task: Task): void => {
    void (async () => {
      setActionError(null);
      try {
        await api.deleteTask(kernel, task.id);
        if (!aliveRef.current) return;
        dropTask(task.id);
        setSelectedId((prev) => (prev === task.id ? null : prev));
        setAiLastRun(null);
        setNotice(t("panels.todo.notice.deleted"));
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  // ── 动作：保存任务（Inspector「保存」）──
  const saveTask = async (id: string, patch: TaskUpdateInput): Promise<boolean> => {
    setActionError(null);
    try {
      const updated = await api.updateTask(kernel, id, patch);
      if (!aliveRef.current) return true;
      applyTask(updated);
      setNotice(t("panels.todo.notice.saved"));
      return true;
    } catch (err) {
      if (aliveRef.current) fail(err);
      return false;
    }
  };

  // ── 动作：checklist（即时保存）──
  const patchChecklist = (task: Task, next: ChecklistItem[]): void => {
    void (async () => {
      setActionError(null);
      try {
        const updated = await api.updateTask(kernel, task.id, { checklist: next });
        if (!aliveRef.current) return;
        applyTask(updated);
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  const addChecklistItem = (task: Task, text: string): void => {
    const trimmed = text.trim();
    if (trimmed === "") return;
    patchChecklist(task, [...task.checklist, { id: "", text: trimmed, done: false }]);
  };

  const toggleChecklistItem = (task: Task, itemId: string): void => {
    patchChecklist(
      task,
      task.checklist.map((item) => (item.id === itemId ? { ...item, done: !item.done } : item))
    );
  };

  const removeChecklistItem = (task: Task, itemId: string): void => {
    patchChecklist(
      task,
      task.checklist.filter((item) => item.id !== itemId)
    );
  };

  // ── 动作：交给 AI 执行 ──
  const saveAi = async (taskId: string, ai: TaskAiInput): Promise<boolean> => {
    if (ai.instruction.trim() === "") {
      setActionError({ code: "todo/empty-instruction", message: "" });
      return false;
    }
    setActionError(null);
    try {
      const updated = await api.setTaskAi(kernel, taskId, ai);
      if (!aliveRef.current) return true;
      applyTask(updated);
      setNotice(t("panels.todo.ai.notice.saved"));
      return true;
    } catch (err) {
      if (aliveRef.current) fail(err);
      return false;
    }
  };

  const clearAi = (taskId: string): void => {
    void (async () => {
      setActionError(null);
      try {
        const updated = await api.setTaskAi(kernel, taskId, null);
        if (!aliveRef.current) return;
        applyTask(updated);
        setAiLastRun(null);
        setNotice(t("panels.todo.ai.notice.cleared"));
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  const runAiNow = (taskId: string): void => {
    void (async () => {
      setActionError(null);
      setAiBusy(true);
      try {
        const res = await api.runTaskAiNow(kernel, taskId, {});
        if (!aliveRef.current) return;
        applyTask(res.task);
        setAiLastRun({
          ok: res.ok,
          at: res.run.at,
          conversationId: res.run.conversationId,
          code: res.run.code,
          error: res.error,
        });
        setNotice(
          res.ok
            ? t("panels.todo.ai.notice.ran")
            : t("panels.todo.ai.notice.runFailed", { error: res.error ?? res.run.code ?? "" })
        );
      } catch (err) {
        if (aliveRef.current) fail(err);
      } finally {
        if (aliveRef.current) setAiBusy(false);
      }
    })();
  };

  const armAi = (taskId: string): void => {
    void (async () => {
      setActionError(null);
      try {
        const res = await api.armTaskAi(kernel, taskId, {});
        if (!aliveRef.current) return;
        applyTask(res.task);
        setNotice(
          res.ok
            ? t("panels.todo.ai.notice.armed")
            : t("panels.todo.ai.notice.armFailed", { error: res.error ?? "" })
        );
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  // ── 动作：项目 ──
  const createProject = async (name: string): Promise<boolean> => {
    const trimmed = name.trim();
    if (trimmed === "") return false;
    setActionError(null);
    try {
      const project = await api.createProject(kernel, { name: trimmed });
      if (!aliveRef.current) return true;
      setProjects((prev) => (prev.some((p) => p.id === project.id) ? prev : [...prev, project]));
      setNotice(t("panels.todo.project.created", { name: project.name }));
      return true;
    } catch (err) {
      if (aliveRef.current) fail(err);
      return false;
    }
  };

  const deleteProject = (id: string): void => {
    void (async () => {
      setActionError(null);
      try {
        await api.deleteProject(kernel, id, {});
        if (!aliveRef.current) return;
        setProjects((prev) => prev.filter((p) => p.id !== id));
        setTasks((prev) =>
          prev.map((task) => (task.projectId === id ? { ...task, projectId: null } : task))
        );
        setViewState((prev) =>
          prev.kind === "project" && prev.projectId === id ? { kind: "smart", list: "inbox" } : prev
        );
        setNotice(t("panels.todo.project.deleted"));
      } catch (err) {
        if (aliveRef.current) fail(err);
      }
    })();
  };

  // ── 只读动作 ──
  const setView = (next: TodoView): void => {
    setViewState(next);
  };

  const select = (id: string | null): void => {
    setSelectedId(id);
    setAiLastRun(null);
  };

  const retryBoot = (): void => {
    setBoot({ state: "loading", error: null });
    setBootTick((n) => n + 1);
  };

  const refresh = (): void => {
    setBootTick((n) => n + 1);
  };

  return {
    t,
    kernelState,
    kernelUsable,
    boot,
    tasks,
    projects,
    view,
    setView,
    displayMode,
    setDisplayMode,
    selectedId,
    selectedTask,
    select,
    actionError,
    clearActionError: () => {
      setActionError(null);
    },
    notice,
    retryBoot,
    refresh,
    quickAdd,
    toggleComplete,
    deleteTask,
    saveTask,
    addChecklistItem,
    toggleChecklistItem,
    removeChecklistItem,
    aiState,
    aiBusy,
    aiLastRun,
    saveAi,
    clearAi,
    runAiNow,
    armAi,
    createProject,
    deleteProject,
  };
}

/** 供测试构造最小内核（仅类型约束用）。 */
export type TodoKernel = KernelClient;
