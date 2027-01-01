// panels/draw/useDraw.ts — 绘图面板控制器（W7-D）：状态 + 异步编排（boot / 生成 / 进度流 / 自动入库 / 历史 / 探测 / sd-server）。
// 视图组件（DrawPanel / DrawForm / DrawResult / DrawHistory）只读本 hook 的返回值并回调动作。

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { KernelConnState } from "@/kernel/types";
import * as api from "./api";
import type {
  DrawFormState,
  DrawGenerateRequest,
  DrawJob,
  DrawJobParams,
  ProbeRequest,
} from "./api";
import { createDrawTranslator, type Translate } from "./i18n";
import {
  applyAssetToForm,
  applyHistoryPrompt,
  applyJobToForm,
  applyQueryParams,
  buildGenerateInput,
  completeProviders,
  formFromConfig,
  ingestInputFor,
  isKernelUsable,
  jobReducer,
  makeJobId,
  progressPercent,
  resolveProvider,
  switchProvider,
  type FieldErrors,
} from "./logic";
import type {
  DrawError,
  DrawHistoryItem,
  GeneratedImage,
  ImageProbeResult,
  ImageProviderId,
  KeyState,
  MediaConfig,
  MediaProviderInfo,
  SdRuntimeStatus,
} from "./types";
import type { PanelProps } from "../types";

export const HISTORY_LIMIT = 100;

/** 可用字符串字段集合（受控输入的 key）。 */
export type StringField =
  | "prompt"
  | "negative"
  | "baseUrl"
  | "model"
  | "apiKey"
  | "size"
  | "steps"
  | "cfg"
  | "seed"
  | "sampler";

/** 字符串字段 → 对应校验错误字段（无校验的字段不在此表）。 */
const FIELD_ERROR_OF: Partial<Record<StringField, keyof FieldErrors>> = {
  prompt: "prompt",
  size: "size",
  steps: "steps",
  cfg: "cfg",
  seed: "seed",
  baseUrl: "baseUrl",
  model: "model",
};

export interface BootState {
  state: "loading" | "ready" | "error";
  error: DrawError | null;
}

export interface ProbeState {
  state: "idle" | "probing" | "done" | "error";
  result: ImageProbeResult | null;
  error: DrawError | null;
}

export interface SdState {
  state: "idle" | "loading" | "ready" | "error";
  status: SdRuntimeStatus | null;
  busy: boolean;
  /** 面板本地提示 key（如未配置模型路径）。 */
  errorKey: string | null;
  /** 原始错误消息（rpc / host 失败）。 */
  errorMessage: string | null;
}

export interface HistoryState {
  state: "loading" | "ready" | "error";
  items: DrawHistoryItem[];
  total: number;
  error: DrawError | null;
}

export interface DrawController {
  t: Translate;
  kernelState: KernelConnState;
  kernelUsable: boolean;
  boot: BootState;
  providers: MediaProviderInfo[];
  config: MediaConfig | null;
  keys: KeyState | null;
  form: DrawFormState;
  fieldErrors: FieldErrors;
  job: DrawJob | null;
  probeState: ProbeState;
  sd: SdState;
  history: HistoryState;
  notice: string | null;
  retryBoot: () => void;
  setField: (key: StringField, value: string) => void;
  changeProvider: (provider: ImageProviderId) => void;
  generate: () => void;
  cancel: () => void;
  retryIngest: (index: number) => void;
  continueFromJob: () => void;
  probe: () => void;
  refreshSd: () => void;
  startSd: () => void;
  stopSd: () => void;
  refreshHistory: () => void;
  continueFromHistory: (item: DrawHistoryItem) => void;
  openInGallery: (assetId: string) => void;
}

const INITIAL_BOOT: BootState = { state: "loading", error: null };
const INITIAL_PROBE: ProbeState = { state: "idle", result: null, error: null };
const INITIAL_SD: SdState = {
  state: "idle",
  status: null,
  busy: false,
  errorKey: null,
  errorMessage: null,
};
const INITIAL_HISTORY: HistoryState = { state: "loading", items: [], total: 0, error: null };

export function useDraw(props: PanelProps): DrawController {
  const { kernel, i18n, navigate } = props;
  const t = createDrawTranslator(i18n);

  // ── 初始深链参数快照（`#/draw?prompt=…`，图库「再来一张」用）──
  const [initialParams] = useState<URLSearchParams>(
    () => new URLSearchParams(props.params.toString())
  );

  // ── 内核连接状态（connecting | ready | degraded | down；degraded 仍可用）──
  const [kernelState, setKernelState] = useState<KernelConnState>(() => kernel.status().state);
  useEffect(() => {
    const unsubscribe = kernel.subscribeStatus((s) => {
      setKernelState(s.state);
    });
    return unsubscribe;
  }, [kernel]);
  const kernelUsable = isKernelUsable(kernelState);

  // ── 状态 ──
  const [boot, setBoot] = useState<BootState>(INITIAL_BOOT);
  const [reloadTick, setReloadTick] = useState(0);
  const [providers, setProviders] = useState<MediaProviderInfo[]>(() => completeProviders([]));
  const [config, setConfig] = useState<MediaConfig | null>(null);
  const [keys, setKeys] = useState<KeyState | null>(null);
  const [form, setForm] = useState<DrawFormState>(() =>
    applyQueryParams(
      formFromConfig({ ...EMPTY_CONFIG }),
      initialParams,
      null,
      completeProviders([])
    )
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [job, dispatchJob] = useReducer(jobReducer, null as DrawJob | null);
  const [probeState, setProbeState] = useState<ProbeState>(INITIAL_PROBE);
  const [sd, setSd] = useState<SdState>(INITIAL_SD);
  const [history, setHistory] = useState<HistoryState>(INITIAL_HISTORY);
  const [notice, setNotice] = useState<string | null>(null);

  // ── 可变句柄（只在效应/事件回调里读写，渲染期不碰）──
  const aliveRef = useRef(true);
  const hydratedRef = useRef(false);
  const currentJobRef = useRef<string | null>(null);
  const progressAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      currentJobRef.current = null;
      progressAbortRef.current?.abort();
    };
  }, []);

  // ── 历史（gallery.drawHistory：已合并 mychat_draw 旧记录）──
  const loadHistory = useCallback(async (): Promise<void> => {
    setHistory((prev) => ({ ...prev, state: "loading", error: null }));
    try {
      const res = await api.drawHistory(kernel, { limit: HISTORY_LIMIT });
      if (!aliveRef.current) return;
      setHistory({ state: "ready", items: res.items, total: res.total, error: null });
    } catch (err) {
      if (!aliveRef.current) return;
      setHistory({ state: "error", items: [], total: 0, error: api.toDrawError(err) });
    }
  }, [kernel]);

  // ── 内置 sd-server 状态（runtimes.sdStatus → host.call sd.status）──
  const loadSd = useCallback(async (): Promise<void> => {
    setSd((prev) => ({
      ...prev,
      state: prev.status === null ? "loading" : prev.state,
      busy: false,
    }));
    try {
      const status = await api.sdStatus(kernel);
      if (!aliveRef.current) return;
      setSd({
        state: "ready",
        status,
        busy: false,
        errorKey: null,
        errorMessage: status.error,
      });
    } catch (err) {
      if (!aliveRef.current) return;
      setSd({
        state: "error",
        status: null,
        busy: false,
        errorKey: null,
        errorMessage: api.toDrawError(err).message,
      });
    }
  }, [kernel]);

  // ── 启动加载：内核可用时拉取服务商 + 配置（失败 → 错误态可重试）──
  useEffect(() => {
    if (!kernelUsable) return;
    let alive = true;
    void (async () => {
      const [prosRes, cfgRes] = await Promise.allSettled([
        api.listProviders(kernel),
        api.getConfig(kernel),
      ]);
      if (!alive) return;
      if (cfgRes.status === "rejected") {
        setBoot({ state: "error", error: api.toDrawError(cfgRes.reason) });
        return;
      }
      const loadedProviders =
        prosRes.status === "fulfilled" ? completeProviders(prosRes.value) : completeProviders([]);
      const cfg = cfgRes.value;
      setProviders(loadedProviders);
      setConfig(cfg.config);
      setKeys(cfg.keys.draw_api_key);
      if (!hydratedRef.current) {
        hydratedRef.current = true;
        setForm(
          applyQueryParams(formFromConfig(cfg.config), initialParams, cfg.config, loadedProviders)
        );
      }
      setBoot({ state: "ready", error: null });
      void loadSd();
      void loadHistory();
    })();
    return () => {
      alive = false;
    };
  }, [kernel, kernelState, kernelUsable, reloadTick, loadSd, loadHistory, initialParams]);

  // ── 入库单张图（best-effort；失败可在结果区手动重试）──
  const ingestOne = useCallback(
    async (
      jobId: string,
      index: number,
      image: GeneratedImage,
      params: DrawJobParams,
      seed: number | null
    ): Promise<void> => {
      dispatchJob({
        type: "ingest",
        id: jobId,
        index,
        ingest: { state: "ingesting", assetId: null, deduped: false, error: null },
      });
      try {
        const res = await api.ingestDraw(kernel, ingestInputFor({ params, seed }, image));
        dispatchJob({
          type: "ingest",
          id: jobId,
          index,
          ingest: { state: "done", assetId: res.assetId, deduped: res.deduped, error: null },
        });
      } catch (err) {
        dispatchJob({
          type: "ingest",
          id: jobId,
          index,
          ingest: {
            state: "failed",
            assetId: null,
            deduped: false,
            error: api.toDrawError(err).message,
          },
        });
      }
    },
    [kernel]
  );

  // ── 进度流（mux `media/imageProgress`）：只更新进度/阶段，终态以 rpc 返回为准 ──
  const pumpProgress = useCallback(
    async (jobId: string, signal: AbortSignal): Promise<void> => {
      try {
        for await (const ev of api.imageProgressStream(kernel, jobId, signal)) {
          if (signal.aborted) break;
          if (ev.jobId !== jobId) continue;
          if (ev.phase === "error" || ev.phase === "done") continue;
          dispatchJob({
            type: "progress",
            id: jobId,
            progress: progressPercent(ev),
            phase: ev.phase,
          });
        }
      } catch {
        // 进度流是锦上添花：订阅失败/中断不影响生成结果（rpc 返回值权威）。
      }
    },
    [kernel]
  );

  const refreshHistoryAfterIngest = useCallback((): void => {
    void loadHistory();
  }, [loadHistory]);

  // ── 生成主流程：先订阅进度流，再调 media.imageGenerate；成功后自动入库并刷新历史 ──
  const runGenerate = useCallback(
    async (jobId: string, request: DrawGenerateRequest, params: DrawJobParams): Promise<void> => {
      try {
        const result = await api.generateImage(kernel, request);
        if (currentJobRef.current !== jobId) return;
        progressAbortRef.current?.abort();
        if (result.images.length === 0) {
          dispatchJob({
            type: "error",
            id: jobId,
            error: { code: "media/no-image", message: "" },
          });
          return;
        }
        dispatchJob({
          type: "done",
          id: jobId,
          seed: result.seed,
          elapsedMs: result.elapsedMs,
          images: result.images,
        });
        for (let i = 0; i < result.images.length; i += 1) {
          const image = result.images[i];
          if (image === undefined) continue;
          await ingestOne(jobId, i, image, params, result.seed);
        }
        refreshHistoryAfterIngest();
      } catch (err) {
        if (currentJobRef.current !== jobId) return;
        progressAbortRef.current?.abort();
        dispatchJob({ type: "error", id: jobId, error: api.toDrawError(err) });
      }
    },
    [kernel, ingestOne, refreshHistoryAfterIngest]
  );

  // ── 动作：表单 ──
  const setField = (key: StringField, value: string): void => {
    setForm((prev) => ({ ...prev, [key]: value }));
    const errKey = FIELD_ERROR_OF[key];
    if (errKey === undefined) return;
    setFieldErrors((prev) => {
      if (prev[errKey] === undefined) return prev;
      const next: FieldErrors = { ...prev };
      delete next[errKey];
      return next;
    });
  };

  const changeProvider = (provider: ImageProviderId): void => {
    setForm((prev) => switchProvider(prev, provider, config, providers));
    setFieldErrors({});
    setProbeState(INITIAL_PROBE);
    if (kernelUsable) {
      void api.saveConfig(kernel, { provider }).catch(() => undefined);
      if (provider === "sd-local") void loadSd();
    }
  };

  // ── 动作：生成 / 取消 ──
  const generate = (): void => {
    if (job !== null && job.status === "running") return;
    if (!kernelUsable) return;
    const jobId = makeJobId();
    const built = buildGenerateInput(jobId, form, providers);
    if (!built.ok) {
      setFieldErrors(built.errors);
      return;
    }
    setFieldErrors({});
    setNotice(null);
    const { request, params } = built.value;
    dispatchJob({
      type: "start",
      job: {
        id: jobId,
        params,
        status: "running",
        progress: 0,
        phase: "start",
        images: [],
        seed: null,
        elapsedMs: null,
        error: null,
        startedAt: Date.now(),
      },
    });
    currentJobRef.current = jobId;
    progressAbortRef.current?.abort();
    const abort = new AbortController();
    progressAbortRef.current = abort;
    void pumpProgress(jobId, abort.signal);
    void runGenerate(jobId, request, params);
  };

  const cancel = (): void => {
    if (job === null || job.status !== "running") return;
    currentJobRef.current = null;
    progressAbortRef.current?.abort();
    dispatchJob({ type: "cancel", id: job.id });
  };

  const retryIngest = (index: number): void => {
    if (job === null || job.status !== "done") return;
    const image = job.images[index];
    if (image === undefined) return;
    if (image.ingest.state === "ingesting" || image.ingest.state === "done") return;
    void ingestOne(job.id, index, image, job.params, job.seed).then(() => {
      refreshHistoryAfterIngest();
    });
  };

  const continueFromJob = (): void => {
    if (job === null) return;
    setForm((prev) => applyJobToForm(prev, job));
    setFieldErrors({});
  };

  // ── 动作：连接测试（media.imageProbe）──
  const probe = (): void => {
    if (!kernelUsable) return;
    const meta = resolveProvider(providers, form.provider);
    const req: ProbeRequest = { provider: form.provider };
    const baseUrl = form.baseUrl.trim();
    if (meta.needsBaseUrl && baseUrl !== "") req.baseUrl = baseUrl;
    const apiKey = form.apiKey.trim();
    if (form.provider === "openai-images" && apiKey !== "") req.apiKey = apiKey;
    setProbeState({ state: "probing", result: null, error: null });
    void (async () => {
      try {
        const result = await api.probeImage(kernel, req);
        if (!aliveRef.current) return;
        setProbeState({ state: "done", result, error: null });
      } catch (err) {
        if (!aliveRef.current) return;
        setProbeState({ state: "error", result: null, error: api.toDrawError(err) });
      }
    })();
  };

  // ── 动作：内置 sd-server 启停（runtimes.componentsStart/Stop）──
  const refreshSd = (): void => {
    if (!kernelUsable) return;
    void loadSd();
  };

  const startSd = (): void => {
    if (!kernelUsable) return;
    const sdCfg = config?.sd ?? null;
    if (sdCfg === null || sdCfg.modelPath.trim() === "") {
      setSd((prev) => ({
        ...prev,
        errorKey: "panels.draw.sd.needModel",
        errorMessage: null,
      }));
      return;
    }
    setSd((prev) => ({ ...prev, busy: true, errorKey: null, errorMessage: null }));
    void (async () => {
      try {
        const res = await api.sdStart(kernel, sdCfg);
        if (!aliveRef.current) return;
        setSd({
          state: "ready",
          status: res,
          busy: false,
          errorKey: null,
          errorMessage: res.error,
        });
      } catch (err) {
        if (!aliveRef.current) return;
        setSd((prev) => ({
          ...prev,
          busy: false,
          errorKey: null,
          errorMessage: api.toDrawError(err).message,
        }));
      }
    })();
  };

  const stopSd = (): void => {
    if (!kernelUsable) return;
    setSd((prev) => ({ ...prev, busy: true, errorKey: null, errorMessage: null }));
    void (async () => {
      try {
        await api.sdStop(kernel);
        if (!aliveRef.current) return;
        const status = await api.sdStatus(kernel);
        if (!aliveRef.current) return;
        setSd({
          state: "ready",
          status,
          busy: false,
          errorKey: null,
          errorMessage: status.error,
        });
      } catch (err) {
        if (!aliveRef.current) return;
        setSd((prev) => ({
          ...prev,
          busy: false,
          errorKey: null,
          errorMessage: api.toDrawError(err).message,
        }));
      }
    })();
  };

  // ── 动作：历史 ──
  const refreshHistory = (): void => {
    void loadHistory();
  };

  const continueFromHistory = (item: DrawHistoryItem): void => {
    setForm((prev) => applyHistoryPrompt(prev, item));
    setFieldErrors({});
    setNotice(null);
    void (async () => {
      try {
        const asset = await api.getAsset(kernel, item.assetId);
        if (!aliveRef.current) return;
        if (asset === null) {
          setNotice(t("panels.draw.history.partialLoaded"));
          return;
        }
        setForm((prev) => applyAssetToForm(prev, asset));
      } catch {
        if (!aliveRef.current) return;
        setNotice(t("panels.draw.history.partialLoaded"));
      }
    })();
  };

  const openInGallery = (assetId: string): void => {
    navigate(`#/gallery?asset=${encodeURIComponent(assetId)}`);
  };

  return {
    t,
    kernelState,
    kernelUsable,
    boot,
    providers,
    config,
    keys,
    form,
    fieldErrors,
    job,
    probeState,
    sd,
    history,
    notice,
    retryBoot: () => {
      setReloadTick((n) => n + 1);
    },
    setField,
    changeProvider,
    generate,
    cancel,
    retryIngest,
    continueFromJob,
    probe,
    refreshSd,
    startSd,
    stopSd,
    refreshHistory,
    continueFromHistory,
    openInGallery,
  };
}

/** 配置加载前的占位 MediaConfig（与 media DEFAULT_MEDIA_CONFIG 一致）。 */
const EMPTY_CONFIG: MediaConfig = {
  provider: "openai-images",
  baseUrl: "",
  model: "",
  defaults: { size: "1024x1024", steps: 20, cfgScale: 7, seed: -1, sampler: "" },
  comfyWorkflow: "",
  sd: { serverPath: "", modelPath: "", port: 0 },
};
