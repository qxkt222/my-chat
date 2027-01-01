// panels/todo/useAutomation.ts — 「自动化」tab 控制器（W9-B）：workflows ns 的列表 / 选中工作流 / 运行历史 /
// 立即运行 / 启停 / 改名 / 清空历史。内核面只经 PanelProps.kernel（rpc）。
// 状态派生说明（react-hooks v7）：effect 里只发请求、在回调里落状态；「加载中/就绪/错误」由已落库结果 + 当前选中派生；
// 动作读闭包里的当前 state（handler 每次渲染重建）。

import { useEffect, useRef, useState } from "react";
import type { KernelClient } from "@/kernel/types";
import * as api from "./api";
import { pickSelectedWorkflow, type TodoT } from "./logic";
import type { TodoErrorInfo, Workflow, WorkflowRun } from "./types";

export interface WorkflowsState {
  state: "loading" | "ready" | "error";
  error: TodoErrorInfo | null;
}

export interface RunsState {
  state: "idle" | "loading" | "ready" | "error";
  runs: WorkflowRun[];
  total: number;
  error: TodoErrorInfo | null;
}

export interface AutomationController {
  t: TodoT;
  kernelUsable: boolean;
  state: WorkflowsState;
  workflows: Workflow[];
  selectedId: string | null;
  selected: Workflow | null;
  select: (id: string) => void;
  runsState: RunsState;
  running: boolean;
  busy: boolean;
  actionError: TodoErrorInfo | null;
  clearActionError: () => void;
  notice: string | null;
  lastRun: WorkflowRun | null;
  retry: () => void;
  toggleEnabled: (wf: Workflow) => void;
  rename: (id: string, name: string) => Promise<boolean>;
  runNow: (id: string) => void;
  retryRuns: () => void;
  clearRuns: (id: string) => void;
}

interface RunsLoaded {
  forId: string;
  runs: WorkflowRun[];
  total: number;
  error: TodoErrorInfo | null;
}

const IDLE_RUNS: RunsState = { state: "idle", runs: [], total: 0, error: null };
const LOADING_RUNS: RunsState = { state: "loading", runs: [], total: 0, error: null };

export interface AutomationArgs {
  kernel: KernelClient;
  kernelUsable: boolean;
  t: TodoT;
}

export function useAutomation({ kernel, kernelUsable, t }: AutomationArgs): AutomationController {
  const [state, setState] = useState<WorkflowsState>({ state: "loading", error: null });
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [selectedIdRaw, setSelectedIdRaw] = useState<string | null>(null);
  const [runsLoaded, setRunsLoaded] = useState<RunsLoaded | null>(null);
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<TodoErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<WorkflowRun | null>(null);
  const [workflowTick, setWorkflowTick] = useState(0);
  const [runsTick, setRunsTick] = useState(0);

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const selectedId = pickSelectedWorkflow(workflows, selectedIdRaw);
  const selected =
    selectedId === null ? null : (workflows.find((w) => w.id === selectedId) ?? null);

  // 派生：当前选中工作流的运行历史状态（没拿到该工作流的结果 → loading）。
  let runsState: RunsState;
  if (selectedId === null) runsState = IDLE_RUNS;
  else if (runsLoaded === null || runsLoaded.forId !== selectedId) runsState = LOADING_RUNS;
  else if (runsLoaded.error !== null) {
    runsState = { state: "error", runs: [], total: 0, error: runsLoaded.error };
  } else {
    runsState = { state: "ready", runs: runsLoaded.runs, total: runsLoaded.total, error: null };
  }

  // ── 工作流列表（workflows/list）：挂载 / 内核就绪 / retry / 运行后刷新 ──
  useEffect(() => {
    if (!kernelUsable) return;
    let alive = true;
    void (async () => {
      try {
        const res = await api.listWorkflows(kernel);
        if (!alive) return;
        setWorkflows(res.workflows);
        setState({ state: "ready", error: null });
      } catch (err) {
        if (!alive) return;
        setState({ state: "error", error: api.toTodoError(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, workflowTick]);

  // ── 运行历史（workflows/runs）：选中工作流变化 / 运行后 / 清空后重拉 ──
  useEffect(() => {
    if (!kernelUsable || selectedId === null) return;
    let alive = true;
    const workflowId = selectedId;
    void (async () => {
      try {
        const res = await api.listWorkflowRuns(kernel, workflowId, { limit: 20 });
        if (!alive) return;
        setRunsLoaded({ forId: workflowId, runs: res.runs, total: res.total, error: null });
      } catch (err) {
        if (!alive) return;
        setRunsLoaded({ forId: workflowId, runs: [], total: 0, error: api.toTodoError(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelUsable, selectedId, runsTick]);

  const replaceWorkflow = (next: Workflow): void => {
    setWorkflows((prev) => {
      const idx = prev.findIndex((w) => w.id === next.id);
      if (idx < 0) return [...prev, next];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  };

  // ── 动作：立即运行（workflows/run；等待完成后返回 Run）──
  const runNow = (id: string): void => {
    void (async () => {
      if (running) return;
      setActionError(null);
      setNotice(null);
      setRunning(true);
      try {
        const run = await api.runWorkflow(kernel, id, null);
        if (!aliveRef.current) return;
        setLastRun(run);
        setNotice(t("panels.todo.auto.notice.ran", { id: run.id }));
        setRunsTick((n) => n + 1);
        setWorkflowTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) setActionError(api.toTodoError(err));
      } finally {
        if (aliveRef.current) setRunning(false);
      }
    })();
  };

  // ── 动作：启用 / 停用（workflows/setEnabled）──
  const toggleEnabled = (wf: Workflow): void => {
    void (async () => {
      setActionError(null);
      setBusy(true);
      try {
        const next = await api.setWorkflowEnabled(kernel, wf.id, !wf.enabled);
        if (!aliveRef.current) return;
        replaceWorkflow(next);
        setNotice(
          next.enabled
            ? t("panels.todo.auto.notice.enabled", { name: next.name })
            : t("panels.todo.auto.notice.disabled", { name: next.name })
        );
      } catch (err) {
        if (aliveRef.current) setActionError(api.toTodoError(err));
      } finally {
        if (aliveRef.current) setBusy(false);
      }
    })();
  };

  // ── 动作：改名（workflows/update 部分字段）──
  const rename = async (id: string, name: string): Promise<boolean> => {
    const trimmed = name.trim();
    if (trimmed === "") return false;
    setActionError(null);
    setBusy(true);
    try {
      const next = await api.updateWorkflow(kernel, id, { name: trimmed });
      if (!aliveRef.current) return true;
      replaceWorkflow(next);
      setNotice(t("panels.todo.auto.notice.saved"));
      return true;
    } catch (err) {
      if (aliveRef.current) setActionError(api.toTodoError(err));
      return false;
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  // ── 动作：清空历史（workflows/clearRuns）──
  const clearRuns = (id: string): void => {
    void (async () => {
      setActionError(null);
      setBusy(true);
      try {
        const cleared = await api.clearWorkflowRuns(kernel, id);
        if (!aliveRef.current) return;
        setNotice(t("panels.todo.auto.notice.cleared", { n: cleared }));
        setRunsTick((n) => n + 1);
      } catch (err) {
        if (aliveRef.current) setActionError(api.toTodoError(err));
      } finally {
        if (aliveRef.current) setBusy(false);
      }
    })();
  };

  return {
    t,
    kernelUsable,
    state,
    workflows,
    selectedId,
    selected,
    select: (id: string) => {
      setSelectedIdRaw(id);
      setLastRun(null);
    },
    runsState,
    running,
    busy,
    actionError,
    clearActionError: () => {
      setActionError(null);
    },
    notice,
    lastRun,
    retry: () => {
      setState({ state: "loading", error: null });
      setWorkflowTick((n) => n + 1);
    },
    toggleEnabled,
    rename,
    runNow,
    retryRuns: () => {
      setRunsTick((n) => n + 1);
    },
    clearRuns,
  };
}
