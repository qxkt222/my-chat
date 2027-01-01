// panels/draw/types.ts — 绘图面板的领域类型（W7-D）。
// 契约来源：docs/kernel-namespaces.md §media/runtimes（W5-F）与 §gallery（W6-E）；FREEZE FC-11 / R15 / FR-MEDIA-1。

/** 出图服务商枚举（FC-11，只增）。 */
export const IMAGE_PROVIDER_IDS = ["sd-local", "sdwebui", "comfyui", "openai-images"] as const;
export type ImageProviderId = (typeof IMAGE_PROVIDER_IDS)[number];

export function isImageProviderId(value: unknown): value is ImageProviderId {
  return typeof value === "string" && (IMAGE_PROVIDER_IDS as readonly string[]).includes(value);
}

/** `media/listProviders` 的单项。 */
export interface MediaProviderInfo {
  id: ImageProviderId;
  name: string;
  needsBaseUrl: boolean;
  needsKey: boolean;
  defaultBaseUrl: string;
  description: string;
}

/** `media/getConfig` 的 `config.defaults`。 */
export interface DrawDefaults {
  size: string;
  steps: number;
  cfgScale: number;
  seed: number;
  sampler: string;
}

/** `media/getConfig` 的 `config.sd`（内置 sd-server 配置）。 */
export interface SdRuntimeConfig {
  serverPath: string;
  modelPath: string;
  port: number;
}

/** `media/getConfig` 的 `config`（无密钥明文）。 */
export interface MediaConfig {
  provider: ImageProviderId;
  baseUrl: string;
  model: string;
  defaults: DrawDefaults;
  comfyWorkflow: string;
  sd: SdRuntimeConfig;
}

export interface KeyState {
  configured: boolean;
  masked?: string;
}

export interface MediaConfigResponse {
  config: MediaConfig;
  keys: { draw_api_key: KeyState };
}

/** `media/imageProgress` 流的事件（W5-F progress.ts）。 */
export type ImagePhase =
  | "start"
  | "submitting"
  | "queued"
  | "polling"
  | "progress"
  | "downloading"
  | "saving"
  | "done"
  | "error";

export interface ImageProgressEvent {
  jobId: string;
  provider: string;
  phase: ImagePhase | string;
  ts: number;
  percent?: number;
  step?: number;
  totalSteps?: number;
  attempt?: number;
  images?: number;
  message?: string;
}

/** 产物图片条目（media.imageGenerate → images[]）。 */
export interface GeneratedImage {
  /** 绝对路径（仅展示/诊断用，不直接给 WebView）。 */
  path: string;
  /** `<FILES_ROOT>` 相对 posix 路径，如 `generated/gen-xxx.png`（显示走 `http://mcmedia.localhost/files/<relPath>`，见 logic.ts mediaUrl）。 */
  relPath: string;
  mime: string;
  bytes: number;
}

/** `media/imageGenerate` 结果。 */
export interface ImageGenerateResult {
  provider: string;
  jobId: string;
  seed: number | null;
  images: GeneratedImage[];
  elapsedMs: number;
}

/** `media/imageProbe` 结果（离线为 `{online:false}`，不抛）。 */
export interface ImageProbeResult {
  provider: string;
  online: boolean;
  models: string[];
  samplers: string[];
  port: number | null;
  error: string | null;
}

/** `runtimes/sdStatus`（host.call sd.status）结果。 */
export interface SdRuntimeStatus {
  running: boolean;
  port: number | null;
  pid: number | null;
  error: string | null;
}

/** `runtimes/componentsStart` 结果（sd_start）。 */
export interface SdStartResult {
  running: boolean;
  port: number | null;
  pid: number | null;
  error: string | null;
}

/** `gallery/ingestDraw` 请求（只含面板会发送的字段）。 */
export interface IngestDrawInput {
  relPath: string;
  prompt: string;
  negative?: string;
  model?: string;
  steps?: number;
  cfg?: number;
  seed?: number;
  sampler?: string;
  size?: string;
}

/** `gallery/ingestDraw` 结果（只取面板用到的字段）。 */
export interface IngestDrawResult {
  assetId: string;
  deduped: boolean;
}

/** `gallery/get` 返回的资产（只取面板用到的字段）。 */
export interface GalleryAsset {
  id: string;
  relPath: string;
  thumbPath: string;
  prompt: string | null;
  sourceRef: GallerySourceRef | null;
}

/** `Asset.sourceRef`（R15：绘图产物的生成参数）。 */
export interface GallerySourceRef {
  prompt?: string;
  negative?: string;
  model?: string;
  steps?: number;
  cfg?: number;
  seed?: number;
  sampler?: string;
  size?: string;
  generatedRelPath?: string;
}

/** `gallery/drawHistory` 单项：legacy `mychat_draw.history` 与图库 `source:'draw'` 的合并视图。 */
export interface DrawHistoryItem {
  id: string;
  legacyId: string | null;
  prompt: string;
  image_path: string;
  relPath: string;
  createdAt: string;
  origin: "legacy" | "gallery";
  assetId: string;
  model: string | null;
  favorite: boolean;
  thumbPath: string | null;
}

/** 结构化错误（来自 KernelRpcError 或传输层）。 */
export interface DrawError {
  code: string;
  message: string;
}
