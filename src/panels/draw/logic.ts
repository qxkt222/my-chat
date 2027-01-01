// panels/draw/logic.ts — 绘图面板的纯函数（W7-D）：表单构建/校验、进度百分比、任务 reducer、
// mcmedia URL、历史/结果回填、错误码映射。无 React、无 I/O，单测直接覆盖。

import {
  fallbackProviders,
  fallbackProvider,
  type DrawFormState,
  type DrawGenerateRequest,
  type DrawJob,
  type DrawJobParams,
  type IngestState,
  type ResultImage,
} from "./api";
import {
  IMAGE_PROVIDER_IDS,
  isImageProviderId,
  type DrawError,
  type DrawHistoryItem,
  type GalleryAsset,
  type GeneratedImage,
  type ImageProgressEvent,
  type ImageProviderId,
  type IngestDrawInput,
  type MediaConfig,
  type MediaProviderInfo,
} from "./types";

export const SIZE_OPTIONS = ["512x512", "768x768", "1024x1024", "1024x1536", "1536x1024"];

export type FormField = "prompt" | "size" | "steps" | "cfg" | "seed" | "baseUrl" | "model";

/** 表单校验错误：字段 → i18n key（panels.draw.err.*）。 */
export type FieldErrors = Partial<Record<FormField, string>>;

const SIZE_RE = /^(\d{2,4})x(\d{2,4})$/i;
const URL_RE = /^https?:\/\/\S+$/i;
const INT_RE = /^-?\d+$/;
const FLOAT_RE = /^-?\d+(?:\.\d+)?$/;

/** 尺寸合法：`宽x高`，每边 64–4096（与 media parseSize 的接受区间一致）。 */
export function isValidSize(size: string): boolean {
  const m = SIZE_RE.exec(size.trim());
  if (m === null) return false;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w >= 64 && w <= 4096 && h >= 64 && h <= 4096;
}

function parseIntStrict(raw: string): number | null {
  const s = raw.trim();
  if (!INT_RE.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

function parseFloatStrict(raw: string): number | null {
  const s = raw.trim();
  if (!FLOAT_RE.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 内核连接状态是否可用（degraded = 已就绪但延迟高，仍可用）。 */
export function isKernelUsable(state: string): boolean {
  return state === "ready" || state === "degraded";
}

/** 默认表单（配置加载前的占位值，与 media DEFAULT_MEDIA_CONFIG 一致）。 */
export function makeDefaultForm(): DrawFormState {
  return {
    provider: "openai-images",
    prompt: "",
    negative: "",
    baseUrl: "",
    model: "",
    apiKey: "",
    size: "1024x1024",
    steps: "20",
    cfg: "7",
    seed: "-1",
    sampler: "",
  };
}

/** 由 `media/getConfig` 生成初始表单（prompt/negative/apiKey 留空）。 */
export function formFromConfig(config: MediaConfig): DrawFormState {
  return {
    provider: config.provider,
    prompt: "",
    negative: "",
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: "",
    size: config.defaults.size,
    steps: String(config.defaults.steps),
    cfg: String(config.defaults.cfgScale),
    seed: String(config.defaults.seed),
    sampler: config.defaults.sampler,
  };
}

/** 把 `media/listProviders` 结果补全为固定的 4 项（枚举顺序；缺失项用静态元数据）。 */
export function completeProviders(list: readonly MediaProviderInfo[]): MediaProviderInfo[] {
  const out: MediaProviderInfo[] = [];
  for (const fb of fallbackProviders()) {
    out.push(list.find((p) => p.id === fb.id) ?? fb);
  }
  return out;
}

/** 按 id 取服务商元数据（列表缺项时回退静态元数据）。 */
export function resolveProvider(
  providers: readonly MediaProviderInfo[],
  id: ImageProviderId
): MediaProviderInfo {
  return providers.find((p) => p.id === id) ?? fallbackProvider(id);
}

/** 切换到某服务商时的初始服务地址：与已保存配置同一服务商 → 配置值；否则 → 该服务商默认地址。 */
export function initialBaseUrl(
  provider: ImageProviderId,
  config: MediaConfig | null,
  providers: readonly MediaProviderInfo[]
): string {
  if (config !== null && config.provider === provider) return config.baseUrl;
  return resolveProvider(providers, provider).defaultBaseUrl;
}

/** 切换服务商：只改 provider 与 baseUrl（其余参数保留）。 */
export function switchProvider(
  form: DrawFormState,
  provider: ImageProviderId,
  config: MediaConfig | null,
  providers: readonly MediaProviderInfo[]
): DrawFormState {
  return { ...form, provider, baseUrl: initialBaseUrl(provider, config, providers) };
}

/**
 * 深链查询参数覆盖表单（`#/draw?prompt=…&negative=…&size=…&steps=…&cfg=…&seed=…&sampler=…&model=…&provider=…`）。
 * 只接受合法值；来自图库「再来一张」时至少带 `prompt`。
 */
export function applyQueryParams(
  form: DrawFormState,
  params: URLSearchParams,
  config: MediaConfig | null,
  providers: readonly MediaProviderInfo[]
): DrawFormState {
  const next: DrawFormState = { ...form };
  const providerRaw = params.get("provider");
  if (isImageProviderId(providerRaw) && providerRaw !== next.provider) {
    next.provider = providerRaw;
    next.baseUrl = initialBaseUrl(providerRaw, config, providers);
  }
  const prompt = params.get("prompt");
  if (prompt !== null && prompt.trim() !== "") next.prompt = prompt;
  const negative = params.get("negative");
  if (negative !== null && negative.trim() !== "") next.negative = negative;
  const baseUrl = params.get("baseUrl");
  if (baseUrl !== null && URL_RE.test(baseUrl.trim())) next.baseUrl = baseUrl.trim();
  const model = params.get("model");
  if (model !== null && model.trim() !== "" && model.trim().length <= 200)
    next.model = model.trim();
  const size = params.get("size");
  if (size !== null && isValidSize(size)) next.size = size.trim();
  const steps = params.get("steps");
  if (steps !== null) {
    const n = parseIntStrict(steps);
    if (n !== null && n >= 1 && n <= 150) next.steps = String(n);
  }
  const cfg = params.get("cfg");
  if (cfg !== null) {
    const n = parseFloatStrict(cfg);
    if (n !== null && n >= 0 && n <= 30) next.cfg = String(n);
  }
  const seed = params.get("seed");
  if (seed !== null) {
    const n = parseIntStrict(seed);
    if (n !== null && n >= -1) next.seed = String(n);
  }
  const sampler = params.get("sampler");
  if (sampler !== null && sampler.trim() !== "") next.sampler = sampler.trim();
  return next;
}

export interface BuiltGenerate {
  request: DrawGenerateRequest;
  params: DrawJobParams;
}

export type BuildGenerateResult =
  { ok: true; value: BuiltGenerate } | { ok: false; errors: FieldErrors };

/** 校验表单并组装 `media/imageGenerate` 请求 + 任务参数快照。 */
export function buildGenerateInput(
  jobId: string,
  form: DrawFormState,
  providers: readonly MediaProviderInfo[]
): BuildGenerateResult {
  const errors: FieldErrors = {};
  const meta = resolveProvider(providers, form.provider);

  const prompt = form.prompt.trim();
  if (prompt === "") errors.prompt = "panels.draw.err.promptRequired";

  const size = form.size.trim();
  if (!isValidSize(size)) errors.size = "panels.draw.err.sizeFormat";

  const steps = parseIntStrict(form.steps);
  if (steps === null || steps < 1 || steps > 150) errors.steps = "panels.draw.err.stepsRange";

  const cfgScale = parseFloatStrict(form.cfg);
  if (cfgScale === null || cfgScale < 0 || cfgScale > 30) errors.cfg = "panels.draw.err.cfgRange";

  const seed = parseIntStrict(form.seed);
  if (seed === null || seed < -1) errors.seed = "panels.draw.err.seedRange";

  const baseUrl = form.baseUrl.trim();
  const baseRequired = meta.needsBaseUrl && form.provider !== "openai-images";
  if (baseRequired && baseUrl === "") errors.baseUrl = "panels.draw.err.baseUrlRequired";
  else if (baseUrl !== "" && !URL_RE.test(baseUrl))
    errors.baseUrl = "panels.draw.err.baseUrlFormat";

  const model = form.model.trim();
  if (model.length > 200) errors.model = "panels.draw.err.modelTooLong";

  const sampler = form.sampler.trim();
  const negativePrompt = form.negative.trim();
  const apiKey = form.apiKey.trim();

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (steps === null || cfgScale === null || seed === null) {
    // 理论上不可达：上面的校验已把 null 记入 errors。
    return { ok: false, errors: { steps: "panels.draw.err.stepsRange" } };
  }

  const request: DrawGenerateRequest = {
    jobId,
    provider: form.provider,
    prompt,
    size,
    steps,
    cfgScale,
    seed,
  };
  if (negativePrompt !== "") request.negativePrompt = negativePrompt;
  if (sampler !== "") request.sampler = sampler;
  if (model !== "") request.model = model;
  if (meta.needsBaseUrl && baseUrl !== "") request.baseUrl = baseUrl;
  if (form.provider === "openai-images" && apiKey !== "") request.apiKey = apiKey;

  const params: DrawJobParams = {
    provider: form.provider,
    prompt,
    negative: negativePrompt,
    size,
    steps,
    cfgScale,
    seed,
    sampler,
    model,
  };
  return { ok: true, value: { request, params } };
}

/** 进度事件 → 百分比（0–100；单调递增由 reducer 保证）。未知阶段返回 0。 */
export function progressPercent(
  ev: Pick<ImageProgressEvent, "phase" | "percent" | "step" | "totalSteps" | "attempt">
): number {
  const pct =
    typeof ev.percent === "number" && Number.isFinite(ev.percent)
      ? Math.max(0, Math.min(100, ev.percent))
      : null;
  const ratio =
    typeof ev.step === "number" &&
    typeof ev.totalSteps === "number" &&
    ev.totalSteps > 0 &&
    Number.isFinite(ev.step)
      ? Math.max(0, Math.min(1, ev.step / ev.totalSteps))
      : null;
  switch (ev.phase) {
    case "start":
      return 5;
    case "submitting":
      return 15;
    case "queued":
      return 25;
    case "polling":
      return Math.min(60, 30 + Math.max(1, ev.attempt ?? 1) * 4);
    case "progress":
      if (pct !== null) return pct;
      return ratio !== null ? 30 + Math.round(ratio * 30) : 45;
    case "downloading":
      return ratio !== null ? 65 + Math.round(15 * ratio) : 70;
    case "saving":
      return ratio !== null ? 85 + Math.round(12 * ratio) : 88;
    case "done":
      return 100;
    default:
      return 0;
  }
}

const PHASE_KEYS: Record<string, string> = {
  start: "panels.draw.phase.start",
  submitting: "panels.draw.phase.submitting",
  queued: "panels.draw.phase.queued",
  polling: "panels.draw.phase.polling",
  progress: "panels.draw.phase.progress",
  downloading: "panels.draw.phase.downloading",
  saving: "panels.draw.phase.saving",
  done: "panels.draw.phase.done",
  error: "panels.draw.phase.error",
};

/** 进度阶段 → i18n key。 */
export function phaseLabelKey(phase: string): string {
  return PHASE_KEYS[phase] ?? "panels.draw.phase.unknown";
}

const ERROR_KEYS: Record<string, string> = {
  "media/runtime-not-running": "panels.draw.err.runtimeNotRunning",
  "media/not-configured": "panels.draw.err.notConfigured",
  "media/invalid-argument": "panels.draw.err.invalidArgument",
  "media/invalid-image": "panels.draw.err.invalidImage",
  "media/output-dir-unavailable": "panels.draw.err.outputDirUnavailable",
  "media/write-failed": "panels.draw.err.writeFailed",
  "media/no-image": "panels.draw.err.noImage",
  "kernel/not-ready": "panels.draw.err.kernelNotReady",
  "kernel/starting": "panels.draw.err.kernelNotReady",
  "kernel/transport": "panels.draw.err.kernelNotReady",
  "kernel/timeout": "panels.draw.err.kernelNotReady",
};

/** 错误码 → 可读提示 key；未知错误码回退到带 `{message}` 的通用生成失败文案。 */
export function errorMessageKey(code: string): string {
  return ERROR_KEYS[code] ?? "panels.draw.err.generateFailed";
}

/** 该错误码是否使用通用模板（需要 `{message}` 变量）。 */
export function isGenericErrorKey(key: string): boolean {
  return !Object.values(ERROR_KEYS).includes(key);
}

/** WebView2 下自定义协议 `mcmedia://` 的实际可达形态（wry 映射为 `http://mcmedia.localhost/<host>/<path>`）。 */
export const MCMEDIA_HTTP_ORIGIN = "http://mcmedia.localhost";

/**
 * 产物 relPath → mcmedia URL（FR-MEDIA-1：虚拟主机 `files` + `<rel>`，仅允许 media/** 与 generated/**）。
 * 形态用 wry/WebView2 的映射形式 `http://mcmedia.localhost/files/<rel>`（WebView2 对 `mcmedia://` 直链报
 * ERR_UNKNOWN_URL_SCHEME；wry 把自定义协议映射成该 http 形态，Rust `parse_custom_uri` 两种形态都认，
 * 见 src-tauri/src/protocol.rs 头注与 `http://mcmedia.localhost/files/media/a.png` 用例），且 CSP 已放行该源。
 * 绝对路径、空段、`.`/`..`、反斜杠逃逸一律拒绝（返回 null，不渲染 img）。
 */
export function mediaUrl(relPath: string | null | undefined): string | null {
  if (typeof relPath !== "string") return null;
  const cleaned = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (cleaned === "") return null;
  const segments = cleaned.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  const top = segments[0];
  if (top !== "media" && top !== "generated") return null;
  if (segments.length < 2) return null;
  return `${MCMEDIA_HTTP_ORIGIN}/files/${segments.map(encodeURIComponent).join("/")}`;
}

/** 历史条目缩略图 relPath（优先 asset 缩略图，其次 asset 原图，再次 legacy relPath）。 */
export function historyThumbRel(item: DrawHistoryItem): string | null {
  if (item.thumbPath !== null && item.thumbPath !== "") return item.thumbPath;
  if (item.relPath !== "") return item.relPath;
  return null;
}

/** 耗时毫秒 → 秒（保留 1 位小数）。 */
export function formatElapsed(elapsedMs: number): string {
  const safe = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  return (safe / 1000).toFixed(1);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** ISO 时间 → 本地 `YYYY-MM-DD HH:mm`；无法解析则原样返回。 */
export function formatTimestamp(iso: string): string {
  if (iso.trim() === "") return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}`;
}

/** 生成唯一的 jobId（匹配 `^[A-Za-z0-9_-]{1,64}$`）。 */
export function makeJobId(now: number = Date.now(), rand: () => number = Math.random): string {
  const tail = Math.floor(rand() * 0x7fffffff).toString(36);
  return `job-${now.toString(36)}-${tail}`;
}

/** 初始入库状态。 */
export function pendingIngest(): IngestState {
  return { state: "pending", assetId: null, deduped: false, error: null };
}

// ── 任务状态机 ────────────────────────────────────────────────────────────

export type JobAction =
  | { type: "start"; job: DrawJob }
  | { type: "progress"; id: string; progress: number; phase: string }
  | { type: "done"; id: string; seed: number | null; elapsedMs: number; images: GeneratedImage[] }
  | { type: "error"; id: string; error: DrawError }
  | { type: "cancel"; id: string }
  | { type: "ingest"; id: string; index: number; ingest: IngestState };

/** 任务 reducer：只接受当前任务（同 id、running 才接受 progress/done/error/cancel）的动作。 */
export function jobReducer(job: DrawJob | null, action: JobAction): DrawJob | null {
  switch (action.type) {
    case "start":
      return action.job;
    case "progress": {
      if (job === null || job.id !== action.id || job.status !== "running") return job;
      const progress = Math.max(job.progress, Math.min(100, Math.max(0, action.progress)));
      if (progress === job.progress && action.phase === job.phase) return job;
      return { ...job, progress, phase: action.phase };
    }
    case "done": {
      if (job === null || job.id !== action.id || job.status !== "running") return job;
      const images: ResultImage[] = action.images.map((img) => ({
        ...img,
        ingest: pendingIngest(),
      }));
      return {
        ...job,
        status: "done",
        progress: 100,
        phase: "done",
        images,
        seed: action.seed,
        elapsedMs: action.elapsedMs,
        error: null,
      };
    }
    case "error": {
      if (job === null || job.id !== action.id || job.status !== "running") return job;
      return { ...job, status: "error", error: action.error };
    }
    case "cancel": {
      if (job === null || job.id !== action.id || job.status !== "running") return job;
      return { ...job, status: "canceled", phase: "canceled" };
    }
    case "ingest": {
      if (job === null || job.id !== action.id) return job;
      if (action.index < 0 || action.index >= job.images.length) return job;
      return {
        ...job,
        images: job.images.map((img, i) =>
          i === action.index ? { ...img, ingest: action.ingest } : img
        ),
      };
    }
  }
}

// ── 回填（继续编辑）───────────────────────────────────────────────────────

/** 「继续编辑」：把任务参数（含后端解析出的实际种子）回填到表单。 */
export function applyJobToForm(form: DrawFormState, job: DrawJob): DrawFormState {
  const p = job.params;
  return {
    ...form,
    prompt: p.prompt,
    negative: p.negative,
    size: p.size,
    steps: String(p.steps),
    cfg: String(p.cfgScale),
    seed: String(job.seed ?? p.seed),
    sampler: p.sampler,
    model: p.model,
  };
}

/** 历史条目 → 先回填提示词（完整参数随后由 gallery/get 补齐）。 */
export function applyHistoryPrompt(form: DrawFormState, item: DrawHistoryItem): DrawFormState {
  const prompt = item.prompt.trim();
  if (prompt === "") return form;
  return { ...form, prompt: item.prompt, ...(item.model !== null ? { model: item.model } : {}) };
}

/** gallery/get 的资产 → 用 sourceRef（绘图参数）回填表单。 */
export function applyAssetToForm(form: DrawFormState, asset: GalleryAsset): DrawFormState {
  const ref = asset.sourceRef;
  const next: DrawFormState = { ...form };
  const prompt = ref?.prompt ?? asset.prompt ?? "";
  if (prompt !== "") next.prompt = prompt;
  if (ref === null) return next;
  if (ref.negative !== undefined) next.negative = ref.negative;
  if (ref.size !== undefined && isValidSize(ref.size)) next.size = ref.size.trim();
  if (ref.steps !== undefined) next.steps = String(ref.steps);
  if (ref.cfg !== undefined) next.cfg = String(ref.cfg);
  if (ref.seed !== undefined) next.seed = String(ref.seed);
  if (ref.sampler !== undefined) next.sampler = ref.sampler;
  if (ref.model !== undefined) next.model = ref.model;
  return next;
}

/** 入库所需的参数快照（任务或其子集）。 */
export interface IngestSource {
  params: DrawJobParams;
  /** 后端解析出的实际种子（随机时为具体值）。 */
  seed: number | null;
}

/** 结果图 → `gallery/ingestDraw` 请求（R15：新绘图产物直接写 mychat_gallery）。 */
export function ingestInputFor(job: IngestSource, image: GeneratedImage): IngestDrawInput {
  const p = job.params;
  const input: IngestDrawInput = {
    relPath: image.relPath,
    prompt: p.prompt,
    steps: p.steps,
    cfg: p.cfgScale,
    size: p.size,
  };
  if (p.negative !== "") input.negative = p.negative;
  if (p.model !== "") input.model = p.model;
  if (p.sampler !== "") input.sampler = p.sampler;
  const seed = job.seed ?? (p.seed >= 0 ? p.seed : null);
  if (seed !== null) input.seed = seed;
  return input;
}

/** 尺寸下拉选项：内置 5 档 + 当前值（若不在其中）。 */
export function sizeOptionsFor(current: string): string[] {
  const trimmed = current.trim();
  if (trimmed === "" || SIZE_OPTIONS.includes(trimmed)) return [...SIZE_OPTIONS];
  return [...SIZE_OPTIONS, trimmed];
}

/** 服务商显示名 key。 */
export function providerLabelKey(id: ImageProviderId): string {
  switch (id) {
    case "sd-local":
      return "panels.draw.provider.sdLocal";
    case "sdwebui":
      return "panels.draw.provider.sdwebui";
    case "comfyui":
      return "panels.draw.provider.comfyui";
    case "openai-images":
      return "panels.draw.provider.openaiImages";
  }
}

/** 服务商说明 key。 */
export function providerDescKey(id: ImageProviderId): string {
  switch (id) {
    case "sd-local":
      return "panels.draw.provider.desc.sdLocal";
    case "sdwebui":
      return "panels.draw.provider.desc.sdwebui";
    case "comfyui":
      return "panels.draw.provider.desc.comfyui";
    case "openai-images":
      return "panels.draw.provider.desc.openaiImages";
  }
}

/** 所有服务商 id 的展示列表（枚举顺序）。 */
export function providerIds(): readonly ImageProviderId[] {
  return IMAGE_PROVIDER_IDS;
}
