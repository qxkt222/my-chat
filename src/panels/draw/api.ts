// panels/draw/api.ts — 绘图面板的内核调用面（W7-D）。
// 只经由 PanelProps.kernel（rpc / stream）访问 `media` / `runtimes` / `gallery` 三个 ns；
// 不直接用 fetch / invoke / localStorage（FREEZE FC-02）。响应一律做防御式归一，坏响应给出结构化错误码。

import type { JsonObject, JsonValue, KernelClient } from "@/kernel/types";
import {
  IMAGE_PROVIDER_IDS,
  isImageProviderId,
  type DrawError,
  type ImageProviderId,
  type DrawHistoryItem,
  type GalleryAsset,
  type GallerySourceRef,
  type GeneratedImage,
  type ImageGenerateResult,
  type ImageProgressEvent,
  type ImageProbeResult,
  type IngestDrawInput,
  type IngestDrawResult,
  type MediaConfig,
  type MediaConfigResponse,
  type MediaProviderInfo,
  type SdRuntimeConfig,
  type SdRuntimeStatus,
  type SdStartResult,
} from "./types";

/** 绘图面板的坏响应 / 业务错误（带 DSH 风格 `code`）。 */
export class DrawPanelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DrawPanelError";
    this.code = code;
  }
}

/** `media/imageGenerate` 请求（wire 实参 = 这些字段；jobId 必须匹配 ^[A-Za-z0-9_-]{1,64}$）。 */
export interface DrawGenerateRequest {
  jobId: string;
  provider: string;
  prompt: string;
  negativePrompt?: string;
  size: string;
  steps: number;
  cfgScale: number;
  seed: number;
  sampler?: string;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

export interface ProbeRequest {
  provider: string;
  baseUrl?: string;
  apiKey?: string;
}

export interface HistoryOptions {
  limit?: number;
  offset?: number;
}

/** `media/saveConfig` 的 patch（只含面板会改的键）。 */
export interface MediaConfigPatch {
  provider?: string;
  baseUrl?: string;
  model?: string;
}

const BAD_RESPONSE = "media/bad-response";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v.length > 0);
}

// ── wire 实参形状（W7-fix）─────────────────────────────────────────────────
// 协议：`POST /api/<ns>/<method>` 的 `payload.args` 顶层键必须**恰好**是 Host 方法形参名（顺序即 argNames；见
// kernel-tests/w3-protocol-args.test.mjs 头注与 docs/kernel-namespaces.md 各节「wire args（顺序）」）——
// 缺失/多余键会被 gateway 以 `gateway/arguments-invalid` 拒绝。单参方法 `request` / `options` 必须包一层
// `{ request: <payload> }` / `{ options: <options> }`；零参方法传 `{}`；`gallery/get` 传 `{ id }`。

/** 把带可选字段的 DTO 归一为纯 JSON 值（丢掉 undefined 字段；这些 DTO 只含 JSON 值）。 */
export function toWireValue(input: object): JsonValue {
  return JSON.parse(JSON.stringify(input)) as JsonValue;
}

/** 单参 `request` 方法的 wire args：`{ request: <payload> }`（media/saveConfig|imageGenerate|imageProbe|imageProgress、runtimes/componentsStart|Stop、gallery/ingestDraw）。 */
export function requestArgs(payload: object): JsonObject {
  return { request: toWireValue(payload) };
}

/** 单参 `options` 方法的 wire args：`{ options: <options> }`（gallery/drawHistory）。 */
export function optionsArgs(options: object): JsonObject {
  return { options: toWireValue(options) };
}

/** 把未知错误归一到 `{code, message}`（KernelRpcError 带 code；传输层错误也带 code）。 */
export function toDrawError(err: unknown): DrawError {
  if (typeof err === "object" && err !== null) {
    const rec = err as { code?: unknown; message?: unknown };
    const code = typeof rec.code === "string" ? rec.code : "";
    const message =
      typeof rec.message === "string" && rec.message !== "" ? rec.message : String(err);
    return { code, message };
  }
  return { code: "", message: err === undefined ? "" : String(err) };
}

// ── 解析器（纯函数，单测直接覆盖）────────────────────────────────────────

const PROVIDER_FALLBACKS: Record<ImageProviderId, Omit<MediaProviderInfo, "id">> = {
  "sd-local": {
    name: "sd-local",
    needsBaseUrl: false,
    needsKey: false,
    defaultBaseUrl: "",
    description: "",
  },
  sdwebui: {
    name: "SD WebUI",
    needsBaseUrl: true,
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:7860",
    description: "",
  },
  comfyui: {
    name: "ComfyUI",
    needsBaseUrl: true,
    needsKey: false,
    defaultBaseUrl: "http://127.0.0.1:8188",
    description: "",
  },
  "openai-images": {
    name: "OpenAI Images",
    needsBaseUrl: true,
    needsKey: true,
    defaultBaseUrl: "https://api.openai.com",
    description: "",
  },
};

/** 静态兜底的服务商元数据（`media/listProviders` 不可用时仍能渲染 4 个服务商）。 */
export function fallbackProviders(): MediaProviderInfo[] {
  return IMAGE_PROVIDER_IDS.map((id) => ({ id, ...PROVIDER_FALLBACKS[id] }));
}

/** 单个服务商的静态兜底元数据。 */
export function fallbackProvider(id: ImageProviderId): MediaProviderInfo {
  return { id, ...PROVIDER_FALLBACKS[id] };
}

/** 解析 `media/listProviders`：只保留枚举内的 id；缺失项用静态元数据补齐；完全无有效项 → 抛 bad-response。 */
export function parseProviders(value: unknown): MediaProviderInfo[] {
  const list = isRecord(value) && Array.isArray(value.providers) ? value.providers : null;
  if (list === null) throw new DrawPanelError(BAD_RESPONSE, "media/listProviders 返回格式异常");
  const byId = new Map<ImageProviderId, MediaProviderInfo>();
  for (const raw of list) {
    if (!isRecord(raw) || !isImageProviderId(raw.id)) continue;
    const fb = PROVIDER_FALLBACKS[raw.id];
    byId.set(raw.id, {
      id: raw.id,
      name: str(raw.name, fb.name) || fb.name,
      needsBaseUrl: bool(raw.needsBaseUrl, fb.needsBaseUrl),
      needsKey: bool(raw.needsKey, fb.needsKey),
      defaultBaseUrl: str(raw.defaultBaseUrl, fb.defaultBaseUrl),
      description: str(raw.description, fb.description),
    });
  }
  if (byId.size === 0)
    throw new DrawPanelError(BAD_RESPONSE, "media/listProviders 未返回任何服务商");
  const out: MediaProviderInfo[] = [];
  for (const id of IMAGE_PROVIDER_IDS) {
    const info = byId.get(id);
    if (info !== undefined) out.push(info);
  }
  return out;
}

/** 解析 `media/getConfig`（容错：缺失字段用默认值；provider 非法时回退 openai-images）。 */
export function parseConfigResponse(value: unknown): MediaConfigResponse {
  const root = isRecord(value) ? value : {};
  const rawCfg = isRecord(root.config) ? root.config : {};
  const rawDefaults = isRecord(rawCfg.defaults) ? rawCfg.defaults : {};
  const rawSd = isRecord(rawCfg.sd) ? rawCfg.sd : {};
  const provider: MediaConfig["provider"] = isImageProviderId(rawCfg.provider)
    ? rawCfg.provider
    : "openai-images";
  const config: MediaConfig = {
    provider,
    baseUrl: str(rawCfg.baseUrl),
    model: str(rawCfg.model),
    defaults: {
      size: str(rawDefaults.size, "1024x1024") || "1024x1024",
      steps: num(rawDefaults.steps) ?? 20,
      cfgScale: num(rawDefaults.cfgScale) ?? 7,
      seed: num(rawDefaults.seed) ?? -1,
      sampler: str(rawDefaults.sampler),
    },
    comfyWorkflow: str(rawCfg.comfyWorkflow),
    sd: {
      serverPath: str(rawSd.serverPath),
      modelPath: str(rawSd.modelPath),
      port: num(rawSd.port) ?? 0,
    },
  };
  const rawKeys = isRecord(root.keys) ? root.keys : {};
  const rawDrawKey = isRecord(rawKeys.draw_api_key) ? rawKeys.draw_api_key : {};
  const masked = str(rawDrawKey.masked);
  return {
    config,
    keys: {
      draw_api_key: {
        configured: bool(rawDrawKey.configured),
        ...(masked !== "" ? { masked } : {}),
      },
    },
  };
}

function parseImage(raw: unknown): GeneratedImage | null {
  if (!isRecord(raw)) return null;
  const relPath = str(raw.relPath).replace(/\\/g, "/").replace(/^\/+/, "");
  if (relPath === "") return null;
  return {
    path: str(raw.path),
    relPath,
    mime: str(raw.mime, "image/png") || "image/png",
    bytes: num(raw.bytes) ?? 0,
  };
}

/** 解析 `media/imageGenerate` 的返回值（images 非数组 → bad-response；空数组合法，由调用方判空）。 */
export function parseGenerateResult(value: unknown): ImageGenerateResult {
  if (!isRecord(value) || !Array.isArray(value.images)) {
    throw new DrawPanelError(BAD_RESPONSE, "media/imageGenerate 返回格式异常（缺少 images）");
  }
  const images: GeneratedImage[] = [];
  for (const raw of value.images) {
    const parsed = parseImage(raw);
    if (parsed !== null) images.push(parsed);
  }
  const rawSeed = num(value.seed);
  return {
    provider: str(value.provider),
    jobId: str(value.jobId),
    seed: rawSeed === null ? null : Math.trunc(rawSeed),
    images,
    elapsedMs: num(value.elapsedMs) ?? 0,
  };
}

/** 解析 `media/imageProbe`（离线 `{online:false}` 合法）。 */
export function parseProbeResult(value: unknown): ImageProbeResult {
  if (!isRecord(value)) throw new DrawPanelError(BAD_RESPONSE, "media/imageProbe 返回格式异常");
  const port = num(value.port);
  const error = str(value.error);
  return {
    provider: str(value.provider),
    online: bool(value.online),
    models: strArray(value.models),
    samplers: strArray(value.samplers),
    port: port === null ? null : Math.trunc(port),
    error: error === "" ? null : error,
  };
}

/** 解析 `runtimes/sdStatus` 或 `runtimes/componentsStart` 的返回值。 */
export function parseSdStatus(value: unknown): SdRuntimeStatus {
  const rec = isRecord(value) ? value : {};
  const port = num(rec.port);
  const pid = num(rec.pid);
  const error = str(rec.error);
  return {
    running: bool(rec.running),
    port: port === null ? null : Math.trunc(port),
    pid: pid === null ? null : Math.trunc(pid),
    error: error === "" ? null : error,
  };
}

/** 解析 `media/imageProgress` 的单个流事件；非对象 → null。 */
export function parseProgressEvent(value: unknown): ImageProgressEvent | null {
  if (!isRecord(value)) return null;
  const jobId = str(value.jobId);
  const phase = str(value.phase);
  if (jobId === "" || phase === "") return null;
  const percent = num(value.percent);
  const step = num(value.step);
  const totalSteps = num(value.totalSteps);
  const attempt = num(value.attempt);
  const images = num(value.images);
  const message = str(value.message);
  return {
    jobId,
    provider: str(value.provider),
    phase,
    ts: num(value.ts) ?? 0,
    ...(percent === null ? {} : { percent }),
    ...(step === null ? {} : { step }),
    ...(totalSteps === null ? {} : { totalSteps }),
    ...(attempt === null ? {} : { attempt }),
    ...(images === null ? {} : { images }),
    ...(message === "" ? {} : { message }),
  };
}

function parseHistoryItem(raw: unknown): DrawHistoryItem | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  if (id === "") return null;
  const asset = isRecord(raw.asset) ? raw.asset : null;
  const thumb = asset !== null ? str(asset.thumbPath) || str(asset.relPath) : "";
  const relPath = str(raw.relPath).replace(/\\/g, "/");
  const origin = raw.origin === "legacy" ? "legacy" : "gallery";
  const model = str(raw.model);
  return {
    id,
    legacyId: typeof raw.legacyId === "string" && raw.legacyId !== "" ? raw.legacyId : null,
    prompt: str(raw.prompt),
    image_path: str(raw.image_path),
    relPath,
    createdAt: str(raw.createdAt),
    origin,
    assetId: str(raw.assetId, id) || id,
    model: model === "" ? null : model,
    favorite: bool(raw.favorite),
    thumbPath: thumb.replace(/\\/g, "/") || null,
  };
}

/** 解析 `gallery/drawHistory`（跳过坏条目；total 缺省 = items.length）。 */
export function parseHistory(value: unknown): { items: DrawHistoryItem[]; total: number } {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new DrawPanelError(BAD_RESPONSE, "gallery/drawHistory 返回格式异常");
  }
  const items: DrawHistoryItem[] = [];
  for (const raw of value.items) {
    const parsed = parseHistoryItem(raw);
    if (parsed !== null) items.push(parsed);
  }
  return { items, total: num(value.total) ?? items.length };
}

function parseSourceRef(raw: unknown): GallerySourceRef | null {
  if (!isRecord(raw)) return null;
  const ref: GallerySourceRef = {};
  const prompt = str(raw.prompt);
  const negative = str(raw.negative);
  const model = str(raw.model);
  const sampler = str(raw.sampler);
  const size = str(raw.size);
  const generatedRelPath = str(raw.generatedRelPath);
  const steps = num(raw.steps);
  const cfg = num(raw.cfg);
  const seed = num(raw.seed);
  if (prompt !== "") ref.prompt = prompt;
  if (negative !== "") ref.negative = negative;
  if (model !== "") ref.model = model;
  if (sampler !== "") ref.sampler = sampler;
  if (size !== "") ref.size = size;
  if (generatedRelPath !== "") ref.generatedRelPath = generatedRelPath;
  if (steps !== null) ref.steps = steps;
  if (cfg !== null) ref.cfg = cfg;
  if (seed !== null) ref.seed = seed;
  return ref;
}

/** 解析 `gallery/get` 的资产（null / 非对象 → null）。 */
export function parseAsset(value: unknown): GalleryAsset | null {
  if (!isRecord(value)) return null;
  const id = str(value.id);
  if (id === "") return null;
  const prompt = str(value.prompt);
  const ref = parseSourceRef(value.sourceRef);
  return {
    id,
    relPath: str(value.relPath).replace(/\\/g, "/"),
    thumbPath: str(value.thumbPath).replace(/\\/g, "/"),
    prompt: prompt === "" ? null : prompt,
    sourceRef: ref,
  };
}

/** 解析 `gallery/ingestDraw`（缺 asset.id → bad-response）。 */
export function parseIngestResult(value: unknown): IngestDrawResult {
  if (!isRecord(value) || !isRecord(value.asset) || str(value.asset.id) === "") {
    throw new DrawPanelError(BAD_RESPONSE, "gallery/ingestDraw 返回格式异常");
  }
  return { assetId: str(value.asset.id), deduped: bool(value.deduped) };
}

// ── 内核调用 ─────────────────────────────────────────────────────────────

// 零参方法：wire args = `{}`（media/listProviders、media/getConfig、runtimes/sdStatus）。

export async function listProviders(kernel: KernelClient): Promise<MediaProviderInfo[]> {
  return parseProviders(await kernel.rpc<JsonValue>("media", "listProviders", {}));
}

export async function getConfig(kernel: KernelClient): Promise<MediaConfigResponse> {
  return parseConfigResponse(await kernel.rpc<JsonValue>("media", "getConfig", {}));
}

/** 持久化服务商选择（尽力而为：调用方吞掉失败，不阻塞 UI）。wire args：`['request']` → `{ request: { patch } }`。 */
export async function saveConfig(kernel: KernelClient, patch: MediaConfigPatch): Promise<void> {
  await kernel.rpc<JsonValue>("media", "saveConfig", requestArgs({ patch }));
}

/** wire args：`['request']` → `{ request: <请求对象> }`。 */
export async function generateImage(
  kernel: KernelClient,
  request: DrawGenerateRequest
): Promise<ImageGenerateResult> {
  return parseGenerateResult(
    await kernel.rpc<JsonValue>("media", "imageGenerate", requestArgs(request))
  );
}

/** wire args：`['request']` → `{ request: { provider?, baseUrl?, apiKey? } }`。 */
export async function probeImage(
  kernel: KernelClient,
  request: ProbeRequest
): Promise<ImageProbeResult> {
  return parseProbeResult(await kernel.rpc<JsonValue>("media", "imageProbe", requestArgs(request)));
}

/** 零参：wire args = `{}`。 */
export async function sdStatus(kernel: KernelClient): Promise<SdRuntimeStatus> {
  return parseSdStatus(await kernel.rpc<JsonValue>("runtimes", "sdStatus", {}));
}

/** 启动内置 sd-server（config 形状：`{modelPath, serverPath?, port?}`，port=0 表示自动分配、不发送）。wire args：`['request']` → `{ request: { component: 'sdcpp', config } }`。 */
export async function sdStart(
  kernel: KernelClient,
  config: SdRuntimeConfig
): Promise<SdStartResult> {
  const wire: Record<string, unknown> = { modelPath: config.modelPath };
  if (config.serverPath.trim() !== "") wire.serverPath = config.serverPath.trim();
  if (config.port > 0) wire.port = config.port;
  return parseSdStatus(
    await kernel.rpc<JsonValue>(
      "runtimes",
      "componentsStart",
      requestArgs({ component: "sdcpp", config: wire })
    )
  );
}

/** wire args：`['request']` → `{ request: { component: 'sdcpp' } }`。 */
export async function sdStop(kernel: KernelClient): Promise<void> {
  await kernel.rpc<JsonValue>("runtimes", "componentsStop", requestArgs({ component: "sdcpp" }));
}

/** wire args：`['options']` → `{ options: <options> }`。 */
export async function drawHistory(
  kernel: KernelClient,
  options: HistoryOptions = {}
): Promise<{ items: DrawHistoryItem[]; total: number }> {
  return parseHistory(await kernel.rpc<JsonValue>("gallery", "drawHistory", optionsArgs(options)));
}

/** wire args：`['request']` → `{ request: <input> }`。 */
export async function ingestDraw(
  kernel: KernelClient,
  input: IngestDrawInput
): Promise<IngestDrawResult> {
  return parseIngestResult(
    await kernel.rpc<JsonValue>("gallery", "ingestDraw", requestArgs(input))
  );
}

/** wire args：`['id']` → `{ id }`。 */
export async function getAsset(kernel: KernelClient, id: string): Promise<GalleryAsset | null> {
  return parseAsset(await kernel.rpc<JsonValue>("gallery", "get", { id }));
}

/** `media/imageProgress` 流的类型化迭代器（带 jobId：回放 + 实时，终止事件后结束）。wire args：`['request']` → `{ request: { jobId } }`。 */
export function imageProgressStream(
  kernel: KernelClient,
  jobId: string,
  signal?: AbortSignal
): AsyncIterable<ImageProgressEvent> {
  const source = kernel.stream(
    "media",
    "imageProgress",
    requestArgs({ jobId }),
    signal ? { signal } : {}
  );
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<ImageProgressEvent> {
      for await (const raw of source) {
        const ev = parseProgressEvent(raw);
        if (ev !== null) yield ev;
      }
    },
  };
}

// ── 表单/领域模型 ────────────────────────────────────────────────────────

/** 面板表单状态（数值项以字符串保存，提交时解析校验）。 */
export interface DrawFormState {
  provider: ImageProviderId;
  prompt: string;
  negative: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  size: string;
  steps: string;
  cfg: string;
  seed: string;
  sampler: string;
}

/** 生成任务的状态机。 */
export type JobStatus = "running" | "done" | "error" | "canceled";

/** 单张结果图的入库状态。 */
export interface IngestState {
  state: "pending" | "ingesting" | "done" | "failed";
  assetId: string | null;
  deduped: boolean;
  error: string | null;
}

export interface ResultImage extends GeneratedImage {
  ingest: IngestState;
}

/** 任务参数快照（不含 apiKey/服务地址，供「继续编辑」与入库元数据使用）。 */
export interface DrawJobParams {
  provider: ImageProviderId;
  prompt: string;
  negative: string;
  size: string;
  steps: number;
  cfgScale: number;
  seed: number;
  sampler: string;
  model: string;
}

export interface DrawJob {
  id: string;
  params: DrawJobParams;
  status: JobStatus;
  progress: number;
  phase: string;
  images: ResultImage[];
  /** 后端解析出的实际种子（随机时为具体值）。 */
  seed: number | null;
  elapsedMs: number | null;
  error: DrawError | null;
  startedAt: number;
}
