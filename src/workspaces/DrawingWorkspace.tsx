// workspaces/DrawingWorkspace.tsx — 绘图工作区
//
// 布局（docs/ui-redesign.md §4.4）：参数侧栏（260px）+ 画布/结果区。
// 新增任务队列（进度 / 取消 / 历史）、历史落盘（后端未就绪时静默降级）、
// 结果保存到本地 / 重新生成 / 参数回填。

import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Download, History, ImagePlus, RotateCcw, Trash2, X } from "lucide-react";
import { useSettingsStore, type DrawEngineSetting } from "@/stores/useSettingsStore";
import { createDir, generateImage, getAppDir, readFileBytes, writeFileBytes } from "@/lib/tauri";
import {
  drawHistoryDelete,
  drawHistoryList,
  drawHistorySave,
  type DrawHistoryItem,
} from "@/lib/ipc/draw";
import { useT } from "@/lib/i18n";
import type { DrawRequest, GenImage } from "@/types";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { showToast } from "@/components/ui/Toast";
import { askConfirm } from "@/components/ui/ConfirmDialog";

type JobStatus = "queued" | "running" | "done" | "error" | "canceled";

interface DrawJob {
  id: string;
  prompt: string;
  request: DrawRequest | null;
  status: JobStatus;
  progress: number;
  images: GenImage[];
  error: string;
  createdAt: number;
}

/**
 * AppShell 用条件渲染切工作区，离开就会卸载组件。输入、参数、任务队列与历史
 * 放在模块级缓存里，回来时 useState 从缓存初始化，用户不会丢失正在做的事情。
 */
const uiCache: {
  prompt: string;
  negative: string;
  size: string | null;
  steps: string | null;
  cfg: string | null;
  seed: string | null;
  sampler: string;
  jobs: DrawJob[];
  activeJobId: string | null;
  history: DrawHistoryItem[];
} = {
  prompt: "",
  negative: "",
  size: null,
  steps: null,
  cfg: null,
  seed: null,
  sampler: "",
  jobs: [],
  activeJobId: null,
  history: [],
};

const SIZE_OPTIONS = ["512x512", "768x768", "1024x1024", "1024x1536", "1536x1024"];

function parseNum(raw: string): number | null {
  const n = Number(raw.trim());
  return raw.trim() !== "" && Number.isFinite(n) ? n : null;
}

/** 时间戳经模块函数读取，避免在组件作用域里直接调用 Date.now（react-hooks/purity）。 */
function nowMs(): number {
  return Date.now();
}

/** 缓存只允许模块作用域写入：组件内直接改模块变量会被 react-hooks/immutability 拦下 */
function rememberUi<K extends keyof typeof uiCache>(key: K, value: (typeof uiCache)[K]): void {
  uiCache[key] = value;
}

/** 卸载时还在 running 的任务在下次进入时标记为中断，避免永远转圈。 */
function normalizeJobs(jobs: DrawJob[]): DrawJob[] {
  return jobs.map((j) =>
    j.status === "running"
      ? { ...j, status: "error", progress: 0, error: "页面已切换，任务中断" }
      : j
  );
}

export function DrawingWorkspace() {
  const t = useT();
  const models = useSettingsStore((s) => s.models);
  const activeModel = useSettingsStore((s) => s.activeModel);
  const drawConfig = useSettingsStore((s) => s.drawConfig);
  const setDrawConfig = useSettingsStore((s) => s.setDrawConfig);
  const model = models.find((m) => m.name === activeModel);

  const [prompt, setPromptState] = useState(uiCache.prompt);
  const [negative, setNegativeState] = useState(uiCache.negative);
  const [size, setSizeState] = useState(uiCache.size ?? drawConfig.defaults.size);
  const [steps, setStepsState] = useState(uiCache.steps ?? String(drawConfig.defaults.steps));
  const [cfg, setCfgState] = useState(uiCache.cfg ?? String(drawConfig.defaults.cfgScale));
  const [seed, setSeedState] = useState(uiCache.seed ?? String(drawConfig.defaults.seed));
  const [sampler, setSamplerState] = useState(uiCache.sampler || drawConfig.defaults.sampler);
  const [jobs, setJobsState] = useState<DrawJob[]>(() => normalizeJobs(uiCache.jobs));
  const [activeJobId, setActiveJobIdState] = useState<string | null>(uiCache.activeJobId);
  const [history, setHistoryState] = useState<DrawHistoryItem[]>(uiCache.history);

  const jobsRef = useRef<DrawJob[]>(jobs);
  const historyRef = useRef<DrawHistoryItem[]>(history);
  const runningRef = useRef(false);
  const cancelledRef = useRef<Set<string>>(new Set());

  const setActiveJobId = (id: string | null) => {
    rememberUi("activeJobId", id);
    setActiveJobIdState(id);
  };

  /** 队列的唯一写入口：同步 ref / 模块缓存，异步循环读到的是最新值。 */
  const commitJobs = (updater: (prev: DrawJob[]) => DrawJob[]) => {
    const next = updater(jobsRef.current);
    jobsRef.current = next;
    rememberUi("jobs", next);
    setJobsState(next);
  };

  const patchJob = (id: string, patch: Partial<DrawJob>) => {
    commitJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  };

  // 受控 setter：同步模块级缓存，组件卸载后回来仍能恢复
  const setPrompt = (v: string) => {
    rememberUi("prompt", v);
    setPromptState(v);
  };
  const setNegative = (v: string) => {
    rememberUi("negative", v);
    setNegativeState(v);
  };
  const setSize = (v: string) => {
    rememberUi("size", v);
    setSizeState(v);
  };
  const setSteps = (v: string) => {
    rememberUi("steps", v);
    setStepsState(v);
  };
  const setCfg = (v: string) => {
    rememberUi("cfg", v);
    setCfgState(v);
  };
  const setSeed = (v: string) => {
    rememberUi("seed", v);
    setSeedState(v);
  };
  const setSampler = (v: string) => {
    rememberUi("sampler", v);
    setSamplerState(v);
  };
  const setHistory = (next: DrawHistoryItem[]) => {
    historyRef.current = next;
    rememberUi("history", next);
    setHistoryState(next);
  };

  // 历史落盘（读失败 wrapper 返回 []，界面显示空历史）
  useEffect(() => {
    let alive = true;
    void drawHistoryList().then((rows) => {
      if (!alive) return;
      historyRef.current = rows;
      rememberUi("history", rows);
      setHistoryState(rows);
    });
    return () => {
      alive = false;
    };
  }, []);

  const isServiceEngine = drawConfig.engine !== "chat-model";
  const engineLabel = (e: DrawEngineSetting): string => {
    if (e === "comfyui") return t("draw.engineComfyui");
    if (e === "sdwebui") return t("draw.engineSdwebui");
    if (e === "openai") return t("draw.engineOpenai");
    return t("draw.engineChatModel");
  };

  /** 组装 Rust DrawRequest：chat-model 沿用旧行为（从当前聊天模型推导），
   *  其余引擎直接用全局绘图设置；URL 归一化交给 Rust。 */
  const buildRequest = (): DrawRequest | null => {
    const base = {
      prompt: prompt.trim(),
      negativePrompt: negative.trim() || null,
      size,
    };
    if (drawConfig.engine === "chat-model") {
      if (!model) return null;
      return {
        ...base,
        engine: "openai",
        baseUrl: model.api_url,
        apiKey: model.api_key || null,
        model: model.model || null,
      };
    }
    return {
      ...base,
      engine: drawConfig.engine,
      baseUrl: drawConfig.baseUrl.trim(),
      apiKey: drawConfig.apiKey || null,
      model: drawConfig.model.trim() || null,
      steps: parseNum(steps),
      cfgScale: parseNum(cfg),
      seed: parseNum(seed),
      sampler: sampler.trim() || null,
      workflowJson:
        drawConfig.engine === "comfyui" && drawConfig.comfyWorkflow.trim()
          ? drawConfig.comfyWorkflow
          : null,
    };
  };

  const canGenerate =
    prompt.trim().length > 0 &&
    (drawConfig.engine === "chat-model" ? !!model : drawConfig.baseUrl.trim().length > 0);

  /** 把成功结果写历史；后端未就绪时静默跳过。 */
  const persistHistory = async (jobPrompt: string, images: GenImage[]): Promise<void> => {
    for (const img of images) {
      const id = await drawHistorySave(null, jobPrompt, img.path);
      if (!id) continue;
      const item: DrawHistoryItem = {
        id,
        prompt: jobPrompt,
        image_path: img.path,
        created_at: new Date().toISOString(),
      };
      setHistory([item, ...historyRef.current]);
    }
  };

  /** 串行消费队列：一次只跑一个（本地绘图服务容易被并发压垮）。 */
  const pump = async (): Promise<void> => {
    if (runningRef.current) return;
    const job = jobsRef.current.find((j) => j.status === "queued");
    if (!job) return;
    runningRef.current = true;
    patchJob(job.id, { status: "running", progress: 5, error: "" });
    setActiveJobId(job.id);

    const tick = window.setInterval(() => {
      commitJobs((prev) =>
        prev.map((j) =>
          j.id === job.id && j.status === "running"
            ? { ...j, progress: Math.min(90, j.progress + 5) }
            : j
        )
      );
    }, 700);

    try {
      if (!job.request) throw new Error(t("draw.needBaseUrl"));
      const images = await generateImage(job.request);
      if (cancelledRef.current.has(job.id)) {
        patchJob(job.id, { status: "canceled", progress: 0, images: [] });
      } else {
        patchJob(job.id, {
          status: "done",
          progress: 100,
          images,
          error: images.length === 0 ? t("draw.noImage") : "",
        });
        if (images.length > 0) void persistHistory(job.prompt, images);
      }
    } catch (e) {
      if (cancelledRef.current.has(job.id)) {
        patchJob(job.id, { status: "canceled", progress: 0, images: [] });
      } else {
        patchJob(job.id, { status: "error", progress: 0, error: String(e) });
      }
    } finally {
      window.clearInterval(tick);
      runningRef.current = false;
      void pump();
    }
  };

  const enqueue = () => {
    const req = buildRequest();
    if (!req || !req.prompt) return;
    const job: DrawJob = {
      id: crypto.randomUUID(),
      prompt: req.prompt,
      request: req,
      status: "queued",
      progress: 0,
      images: [],
      error: "",
      createdAt: nowMs(),
    };
    commitJobs((prev) => [job, ...prev]);
    void pump();
  };

  const cancelJob = (id: string) => {
    cancelledRef.current.add(id);
    const job = jobsRef.current.find((j) => j.id === id);
    if (job?.status === "queued") {
      commitJobs((prev) => prev.filter((j) => j.id !== id));
      return;
    }
    patchJob(id, { status: "canceled", progress: 0 });
  };

  const regenerate = (job: DrawJob) => {
    if (!job.request) return;
    const next: DrawJob = {
      ...job,
      id: crypto.randomUUID(),
      status: "queued",
      progress: 0,
      images: [],
      error: "",
      createdAt: nowMs(),
    };
    commitJobs((prev) => [next, ...prev]);
    void pump();
  };

  /** 参数回填：把某个任务的请求参数写回表单。 */
  const refillParams = (job: DrawJob) => {
    setPrompt(job.prompt);
    const req = job.request;
    if (!req) return;
    if (req.negativePrompt) setNegative(req.negativePrompt);
    setSize(req.size);
    if (req.steps != null) setSteps(String(req.steps));
    if (req.cfgScale != null) setCfg(String(req.cfgScale));
    if (req.seed != null) setSeed(String(req.seed));
    if (req.sampler) setSampler(req.sampler);
  };

  /** 保存结果到应用导出目录（Rust 已把原图写到本地，这里复制一份）。 */
  const saveLocal = async (img: GenImage, index: number) => {
    try {
      const dir = `${await getAppDir()}/exports/draws`;
      await createDir(dir).catch(() => undefined);
      const b64 = await readFileBytes(img.path);
      const ext = img.path.split(".").pop() || "png";
      const dest = `${dir}/${nowMs()}-${index}.${ext}`;
      await writeFileBytes(dest, b64);
      showToast("success", `已保存：${dest}`);
    } catch (e) {
      showToast("error", `保存失败：${String(e)}`);
    }
  };

  const removeHistory = async (item: DrawHistoryItem) => {
    const ok = await askConfirm("删除这条绘图历史？");
    if (!ok) return;
    const deleted = await drawHistoryDelete(item.id);
    if (deleted) {
      setHistory(history.filter((h) => h.id !== item.id));
    } else {
      showToast("error", "历史删除失败（后端可能尚未就绪）");
    }
  };

  const activeJob =
    jobs.find((j) => j.id === activeJobId) ?? jobs.find((j) => j.status === "done") ?? null;
  const sizeOptions = Array.from(new Set([...SIZE_OPTIONS, size]));

  return (
    <Panel
      title={t("draw.title")}
      subtitle={
        isServiceEngine
          ? t("draw.usingService", {
              engine: engineLabel(drawConfig.engine),
              url: drawConfig.baseUrl,
            })
          : t("draw.using", { name: model?.name || t("no.model") })
      }
      actions={
        <div className="flex items-center gap-sp-2">
          <Select
            aria-label={t("draw.engine")}
            value={drawConfig.engine}
            onChange={(v) => void setDrawConfig({ engine: v as DrawEngineSetting })}
            options={[
              { value: "chat-model", label: t("draw.engineChatModel") },
              { value: "openai", label: t("draw.engineOpenai") },
              { value: "comfyui", label: t("draw.engineComfyui") },
              { value: "sdwebui", label: t("draw.engineSdwebui") },
            ]}
            className="w-40"
          />
        </div>
      }
    >
      <div className="flex h-full min-h-0 gap-sp-3">
        {/* ── 参数侧栏（260px） ─────────────────────────── */}
        <aside className="flex w-[260px] shrink-0 flex-col gap-sp-3 overflow-y-auto pr-sp-1">
          <section className="space-y-sp-2">
            <div className="text-fs-12 font-semibold text-ink">提示词</div>
            <Textarea
              aria-label={t("draw.prompt")}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={t("draw.promptPlaceholder")}
              rows={3}
              className="min-h-[72px] resize-none"
            />
            <Textarea
              aria-label={t("draw.negative")}
              value={negative}
              onChange={(e) => setNegative(e.target.value)}
              placeholder={t("draw.negativePlaceholder")}
              rows={2}
              className="min-h-[44px] resize-none"
            />
          </section>

          <section className="grid grid-cols-2 gap-sp-2">
            <Select
              aria-label={t("draw.size")}
              value={size}
              onChange={setSize}
              options={sizeOptions.map((s) => ({ value: s, label: s }))}
            />
            <Input
              aria-label={t("draw.steps")}
              type="number"
              min="1"
              step="1"
              value={steps}
              onChange={(e) => setSteps(e.target.value)}
              hint={t("draw.steps")}
            />
            <Input
              aria-label={t("draw.cfg")}
              type="number"
              min="0"
              step="0.1"
              value={cfg}
              onChange={(e) => setCfg(e.target.value)}
              hint={t("draw.cfg")}
            />
            <Input
              aria-label={t("draw.seed")}
              type="number"
              step="1"
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
              hint={t("draw.seed")}
            />
            <Input
              aria-label={t("draw.sampler")}
              value={sampler}
              onChange={(e) => setSampler(e.target.value)}
              placeholder={t("draw.samplerHint")}
              hint={t("draw.sampler")}
              className="col-span-2"
            />
          </section>

          {/* 任务队列 */}
          <section className="space-y-sp-2 border-t border-line pt-sp-3">
            <div className="flex items-center gap-sp-2">
              <ImagePlus className="h-3.5 w-3.5 text-blue-500" aria-hidden="true" />
              <span className="text-fs-12 font-semibold text-ink">任务队列</span>
              <Badge tone="neutral">{jobs.length}</Badge>
            </div>
            {jobs.length === 0 && (
              <p className="text-fs-11 text-ink-mute">还没有任务。写好提示词后点「生成图片」。</p>
            )}
            {jobs.map((job) => (
              <div
                key={job.id}
                className="rounded-[var(--radius-sm)] border border-line bg-surface p-sp-2"
              >
                <div className="flex items-center gap-sp-2">
                  <button
                    type="button"
                    onClick={() => setActiveJobId(job.id)}
                    className="min-w-0 flex-1 truncate text-left text-fs-11 text-ink hover:text-blue-600"
                    title={job.prompt}
                  >
                    {job.prompt}
                  </button>
                  {(job.status === "queued" || job.status === "running") && (
                    <IconButton
                      icon={<X />}
                      label="取消任务"
                      size="sm"
                      onClick={() => cancelJob(job.id)}
                    />
                  )}
                  <IconButton
                    icon={<RotateCcw />}
                    label="重新生成"
                    size="sm"
                    onClick={() => regenerate(job)}
                  />
                </div>
                <div className="mt-sp-1 flex items-center gap-sp-2">
                  <Badge
                    tone={
                      job.status === "error"
                        ? "danger"
                        : job.status === "done"
                          ? "success"
                          : job.status === "canceled"
                            ? "neutral"
                            : "blue"
                    }
                  >
                    {job.status === "queued"
                      ? "排队"
                      : job.status === "running"
                        ? "生成中"
                        : job.status === "done"
                          ? "完成"
                          : job.status === "canceled"
                            ? "已取消"
                            : "失败"}
                  </Badge>
                  <span className="text-fs-11 text-ink-mute">{job.progress}%</span>
                </div>
                <div className="mt-sp-1 h-1 overflow-hidden rounded-full bg-line">
                  <div
                    className="h-full bg-blue-500 transition-all"
                    style={{ width: `${job.progress}%` }}
                  />
                </div>
                {job.error && <div className="mt-sp-1 text-fs-11 text-danger">{job.error}</div>}
              </div>
            ))}
          </section>

          {/* 历史 */}
          <section className="space-y-sp-2 border-t border-line pt-sp-3">
            <div className="flex items-center gap-sp-2">
              <History className="h-3.5 w-3.5 text-ink-mute" aria-hidden="true" />
              <span className="text-fs-12 font-semibold text-ink">历史</span>
              <Badge tone="neutral">{history.length}</Badge>
            </div>
            {history.length === 0 && (
              <p className="text-fs-11 text-ink-mute">暂无历史（后端未就绪时不会落盘）。</p>
            )}
            {history.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-sp-1 rounded-[var(--radius-sm)] px-sp-1 py-sp-1 hover:bg-surface-2"
              >
                <button
                  type="button"
                  onClick={() => setPrompt(item.prompt)}
                  className="min-w-0 flex-1 truncate text-left text-fs-11 text-ink-dim hover:text-ink"
                  title={item.prompt}
                >
                  {item.prompt}
                </button>
                <IconButton
                  icon={<Trash2 />}
                  label="删除历史"
                  size="sm"
                  onClick={() => void removeHistory(item)}
                />
              </div>
            ))}
          </section>
        </aside>

        {/* ── 画布 / 结果 ──────────────────────────────── */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-sp-3">
          {activeJob && activeJob.status === "done" && activeJob.images.length > 0 && (
            <div className="flex flex-wrap items-center gap-sp-2">
              <span className="text-fs-12 text-ink-mute">
                {t("draw.imagesCount", { n: activeJob.images.length })}
              </span>
              <div className="flex-1" />
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw />}
                onClick={() => regenerate(activeJob)}
              >
                重新生成
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Download />}
                onClick={() => refillParams(activeJob)}
              >
                回填参数
              </Button>
            </div>
          )}

          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-[var(--radius-md)] border border-dashed border-line bg-surface p-sp-2">
            {activeJob && activeJob.images.length > 0 ? (
              <div className="grid w-full grid-cols-2 gap-sp-2">
                {activeJob.images.map((im, i) => (
                  <div key={`${im.path}-${i}`} className="group relative">
                    <img
                      src={convertFileSrc(im.path)}
                      alt={`generated ${i + 1}`}
                      className="h-auto w-full rounded object-contain"
                    />
                    <div className="mt-sp-1 flex justify-end">
                      <IconButton
                        icon={<Download />}
                        label="保存到本地"
                        size="sm"
                        onClick={() => void saveLocal(im, i)}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : activeJob && activeJob.status === "running" ? (
              <div className="w-full max-w-sm space-y-sp-2 text-center">
                <div className="text-fs-13 text-ink-dim">正在生成…</div>
                <div className="h-1.5 overflow-hidden rounded-full bg-line">
                  <div
                    className="h-full bg-blue-500 transition-all"
                    style={{ width: `${activeJob.progress}%` }}
                  />
                </div>
                <div className="text-fs-11 text-ink-mute">{activeJob.progress}%</div>
              </div>
            ) : (
              <EmptyState
                icon={<ImagePlus className="h-6 w-6" />}
                title={t("draw.resultPlaceholder")}
                description={canGenerate ? undefined : t("draw.needBaseUrl")}
              />
            )}
          </div>

          {activeJob?.status === "error" && activeJob.error && (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-danger bg-danger-bg px-sp-3 py-sp-2 text-fs-12 text-danger whitespace-pre-wrap"
            >
              {activeJob.error}
            </div>
          )}

          <div className="flex justify-end">
            <Button
              icon={<ImagePlus />}
              onClick={enqueue}
              disabled={!canGenerate}
              loading={jobs.some((j) => j.status === "running")}
            >
              {jobs.some((j) => j.status === "running") ? t("draw.busy") : t("draw.button")}
            </Button>
          </div>
        </section>
      </div>
    </Panel>
  );
}
