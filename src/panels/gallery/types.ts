// panels/gallery/types.ts — 图库/相册面板领域类型（W9-B）。
// 形状对齐 docs/kernel-namespaces.md §5 `gallery` 节（W6-E kernel-gallery）与 sidecar/plugins/kernel-gallery/src/domain.ts；
// 所有字段都经 api.ts 防御式归一（坏响应不崩）。

/** 资产来源（kernel-gallery ASSET_SOURCES）。 */
export const ASSET_SOURCES = ["draw", "import", "screenshot", "avatar"] as const;
export type AssetSource = (typeof ASSET_SOURCES)[number];

/** `sourceRef` 的绘图参数摘录（AI 绘图来源的提示词/模型/种子等；其余来源为空）。 */
export interface AssetSourceRef {
  prompt: string | null;
  negative: string | null;
  model: string | null;
  sampler: string | null;
  size: string | null;
  steps: number | null;
  cfg: number | null;
  seed: number | null;
  sessionId: string | null;
}

/** mychat_gallery.assets 记录（视图）。 */
export interface GalleryAsset {
  id: string;
  sha256: string;
  relPath: string;
  thumbPath: string;
  kind: "image" | "gif";
  width: number;
  height: number;
  mime: string;
  sizeBytes: number;
  createdAt: string;
  addedAt: string;
  source: AssetSource | string;
  sourceRef: AssetSourceRef | null;
  favorite: boolean;
  albums: string[];
  tags: string[];
  caption: string | null;
  captionModel: string | null;
  legacy: boolean;
}

/** 相册（listAlbums 返回 Album & {count}）。 */
export interface Album {
  id: string;
  name: string;
  coverAssetId: string | null;
  order: number;
  createdAt: string;
  count: number;
}

export interface TagCount {
  tag: string;
  count: number;
}

/** 回收站条目（listTrash 返回 `{assetId, deletedAt, asset}`）。 */
export interface TrashEntry {
  assetId: string;
  deletedAt: string;
  asset: GalleryAsset | null;
}

/** 面板侧结构化错误（code = 内核业务码 / 传输码 / 面板 bad-response）。 */
export interface GalleryErrorInfo {
  code: string;
  message: string;
}

/** `gallery/list|query` 的 options。 */
export interface AssetListOptions {
  q?: string;
  source?: string;
  albumId?: string;
  tag?: string;
  favorite?: boolean;
  kind?: string;
  from?: string;
  to?: string;
  includeLegacy?: boolean;
  sort?: string;
  order?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

/** `gallery/update` 的 patch。 */
export interface AssetPatch {
  favorite?: boolean;
  caption?: string | null;
  captionModel?: string | null;
  tags?: string[];
  albums?: string[];
}

export type CaptionMode = "both" | "caption" | "tags";

export interface CaptionOptions {
  mode?: CaptionMode;
  provider?: string;
  model?: string;
}

export interface CaptionItemResult {
  id: string;
  ok: boolean;
  caption: string | null;
  tags: string[];
  captionModel: string | null;
  code: string | null;
  error: string | null;
}

export interface CaptionResult {
  updated: number;
  failed: number;
  results: CaptionItemResult[];
}

export interface IngestRequest {
  path?: string;
  filename?: string;
  source?: "import" | "screenshot" | "avatar";
  tags?: string[];
  albums?: string[];
}

export interface IngestResult {
  assetId: string;
  deduped: boolean;
}
