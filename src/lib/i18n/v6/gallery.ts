// lib/i18n/v6/gallery.ts — 0.6.0 图库/相册面板（gallery）文案分片（FC-15；key 前缀 panels.gallery.*，只增不删）。
// 归属：W9-B（todo+gallery 合并任务；对应 04-waves §8 的 W9-B/W9-G 行）。zh-CN 默认、en 兜底。
// 接线：`src/lib/i18n/index.ts` 需 `import { galleryV6Messages } from "./v6/gallery"` 并展开进 translations，
// `src/lib/i18n/i18n.test.ts` 的 shards 表登记（共享文件，由收尾 owner 统一合入；面板内 `i18n.ts` 未注册时
// 回退到本分片直接取值——接线前后均可用）。

export const galleryV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 通用 ──
  "panels.gallery.title": { zh: "图库相册", en: "Gallery" },
  "panels.gallery.subtitle": {
    zh: "AI 绘图、导入与截帧的统一图像库",
    en: "One library for AI art, imports and screenshots",
  },
  "panels.gallery.refresh": { zh: "刷新", en: "Refresh" },
  "panels.gallery.actionError.dismiss": { zh: "关闭错误提示", en: "Dismiss error" },
  "panels.gallery.total": { zh: "共 {n} 项", en: "{n} items" },
  "panels.gallery.loadMore": { zh: "加载更多", en: "Load more" },
  "panels.gallery.loadingMore": { zh: "加载中…", en: "Loading…" },
  "panels.gallery.noPreview": { zh: "无预览", en: "No preview" },
  "panels.gallery.legacy": { zh: "旧数据", en: "Legacy" },
  "panels.gallery.select": { zh: "选择", en: "Select" },
  "panels.gallery.selectNamed": { zh: "选择 {id}", en: "Select {id}" },
  "panels.gallery.selectAll": { zh: "全选", en: "Select all" },

  // ── 内核降级 / 启动 ──
  "panels.gallery.kernel.connecting": { zh: "等待内核就绪…", en: "Waiting for the kernel…" },
  "panels.gallery.kernel.down": {
    zh: "内核不可用，图库暂不可用",
    en: "Kernel unavailable; gallery is disabled",
  },
  "panels.gallery.kernel.degraded": {
    zh: "内核响应较慢，操作可能延迟",
    en: "Kernel is slow; actions may be delayed",
  },
  "panels.gallery.kernel.retry": { zh: "重试", en: "Retry" },
  "panels.gallery.kernel.retryHint": {
    zh: "内核恢复后会自动重新加载",
    en: "Reloads automatically when the kernel is back",
  },
  "panels.gallery.boot.loading": { zh: "正在加载图库…", en: "Loading gallery…" },
  "panels.gallery.boot.retry": { zh: "重试", en: "Retry" },
  "panels.gallery.assets.loading": { zh: "正在加载图片…", en: "Loading images…" },

  // ── 左栏 ──
  "panels.gallery.sidebar.label": { zh: "图库导航", en: "Gallery navigation" },
  "panels.gallery.sidebar.library": { zh: "资料库", en: "Library" },
  "panels.gallery.sidebar.sources": { zh: "来源", en: "Sources" },
  "panels.gallery.sidebar.albums": { zh: "相册", en: "Albums" },
  "panels.gallery.sidebar.albumsEmpty": { zh: "还没有相册", en: "No albums yet" },
  "panels.gallery.view.timeline": { zh: "时间线", en: "Timeline" },
  "panels.gallery.view.favorites": { zh: "收藏", en: "Favorites" },
  "panels.gallery.view.trash": { zh: "回收站", en: "Trash" },
  "panels.gallery.view.unknownAlbum": { zh: "相册", en: "Album" },

  // ── 来源 ──
  "panels.gallery.source.draw": { zh: "AI 绘图", en: "AI draw" },
  "panels.gallery.source.import": { zh: "导入", en: "Imported" },
  "panels.gallery.source.screenshot": { zh: "截帧", en: "Screenshot" },
  "panels.gallery.source.avatar": { zh: "头像", en: "Avatar" },
  "panels.gallery.source.unknown": { zh: "其他", en: "Other" },

  // ── 相册 ──
  "panels.gallery.album.add": { zh: "新建", en: "Add" },
  "panels.gallery.album.namePlaceholder": { zh: "相册名称…", en: "Album name…" },
  "panels.gallery.album.delete": { zh: "删除相册", en: "Delete album" },
  "panels.gallery.album.deleteNamed": { zh: "删除相册 {name}", en: "Delete album {name}" },

  // ── 搜索 / 排序 / 导入 ──
  "panels.gallery.search.label": { zh: "搜索图库", en: "Search gallery" },
  "panels.gallery.search.placeholder": {
    zh: "搜索标签、描述、提示词…",
    en: "Search tags, captions, prompts…",
  },
  "panels.gallery.search.submit": { zh: "搜索", en: "Search" },
  "panels.gallery.search.clear": { zh: "清除", en: "Clear" },
  "panels.gallery.sort.label": { zh: "排序", en: "Sort" },
  "panels.gallery.sort.createdAt": { zh: "创建时间", en: "Created" },
  "panels.gallery.sort.addedAt": { zh: "添加时间", en: "Added" },
  "panels.gallery.sort.sizeBytes": { zh: "文件大小", en: "Size" },
  "panels.gallery.import": { zh: "导入图片…", en: "Import…" },
  "panels.gallery.importing": { zh: "导入中…", en: "Importing…" },
  "panels.gallery.import.filterName": { zh: "图片", en: "Images" },

  // ── 时间线分组 ──
  "panels.gallery.date.today": { zh: "今天", en: "Today" },
  "panels.gallery.date.yesterday": { zh: "昨天", en: "Yesterday" },
  "panels.gallery.date.day": { zh: "{date}", en: "{date}" },
  "panels.gallery.date.unknown": { zh: "未知日期", en: "Unknown date" },

  // ── 空态 ──
  "panels.gallery.empty.title": { zh: "这里还没有图片", en: "No images here yet" },
  "panels.gallery.empty.hint": {
    zh: "去「绘图」生成一张，或点右上角「导入图片」；删除的图片可在回收站恢复",
    en: "Generate one in Draw, or use Import above; deleted images can be restored from Trash",
  },

  // ── 多选操作条 ──
  "panels.gallery.selection.label": { zh: "多选操作", en: "Selection actions" },
  "panels.gallery.selection.count": { zh: "已选 {count} 项", en: "{count} selected" },
  "panels.gallery.selection.albumLabel": { zh: "目标相册", en: "Target album" },
  "panels.gallery.selection.noAlbums": { zh: "（还没有相册）", en: "(no albums yet)" },
  "panels.gallery.selection.addToAlbum": { zh: "加入相册", en: "Add to album" },
  "panels.gallery.selection.tagPlaceholder": {
    zh: "标签，逗号分隔…",
    en: "Tags, comma separated…",
  },
  "panels.gallery.selection.addTags": { zh: "打标签", en: "Add tags" },
  "panels.gallery.selection.delete": { zh: "删除（移到回收站）", en: "Delete (to Trash)" },
  "panels.gallery.selection.clear": { zh: "取消选择", en: "Clear" },

  // ── 灯箱 ──
  "panels.gallery.lightbox.label": { zh: "图片预览", en: "Image preview" },
  "panels.gallery.lightbox.loading": { zh: "正在加载图片信息…", en: "Loading image…" },
  "panels.gallery.lightbox.close": { zh: "关闭预览", en: "Close preview" },
  "panels.gallery.lightbox.prev": { zh: "上一张", en: "Previous" },
  "panels.gallery.lightbox.next": { zh: "下一张", en: "Next" },
  "panels.gallery.lightbox.zoomIn": { zh: "放大", en: "Zoom in" },
  "panels.gallery.lightbox.zoomOut": { zh: "缩小", en: "Zoom out" },
  "panels.gallery.lightbox.favorite": { zh: "收藏", en: "Favorite" },
  "panels.gallery.lightbox.unfavorite": { zh: "取消收藏", en: "Unfavorite" },
  "panels.gallery.lightbox.again": { zh: "再来一张", en: "Generate again" },
  "panels.gallery.lightbox.againDisabled": {
    zh: "该图片没有可用的提示词",
    en: "This image has no prompt to reuse",
  },
  "panels.gallery.info.label": { zh: "图片信息", en: "Image info" },
  "panels.gallery.info.dimensions": { zh: "尺寸", en: "Dimensions" },
  "panels.gallery.info.size": { zh: "大小", en: "Size" },
  "panels.gallery.info.mime": { zh: "格式", en: "MIME" },
  "panels.gallery.info.createdAt": { zh: "时间", en: "Created" },
  "panels.gallery.info.id": { zh: "ID", en: "ID" },
  "panels.gallery.info.generation": { zh: "生成参数", en: "Generation" },
  "panels.gallery.info.prompt": { zh: "提示词", en: "Prompt" },
  "panels.gallery.info.negative": { zh: "反向提示词", en: "Negative prompt" },
  "panels.gallery.info.model": { zh: "模型", en: "Model" },
  "panels.gallery.info.stepsUnit": { zh: "步", en: "steps" },

  // ── AI 打标 / 描述 ──
  "panels.gallery.caption.title": { zh: "AI 描述与标签", en: "AI caption & tags" },
  "panels.gallery.caption.empty": { zh: "还没有描述", en: "No caption yet" },
  "panels.gallery.caption.model": { zh: "由 {model} 生成", en: "Generated by {model}" },
  "panels.gallery.caption.modeLabel": { zh: "AI 打标方式", en: "Caption mode" },
  "panels.gallery.caption.mode.both": { zh: "描述 + 标签", en: "Caption + tags" },
  "panels.gallery.caption.mode.caption": { zh: "仅描述", en: "Caption only" },
  "panels.gallery.caption.mode.tags": { zh: "仅标签", en: "Tags only" },
  "panels.gallery.caption.run": { zh: "AI 打标", en: "Caption with AI" },
  "panels.gallery.caption.running": { zh: "AI 打标中…", en: "Captioning…" },
  "panels.gallery.caption.notice": {
    zh: "AI 打标完成：成功 {updated}，失败 {failed}",
    en: "Captioning done: {updated} ok, {failed} failed",
  },

  // ── 标签编辑器 / 相册勾选 ──
  "panels.gallery.tags.title": { zh: "标签", en: "Tags" },
  "panels.gallery.tags.empty": { zh: "还没有标签", en: "No tags yet" },
  "panels.gallery.tags.placeholder": { zh: "添加标签…", en: "Add a tag…" },
  "panels.gallery.tags.add": { zh: "添加", en: "Add" },
  "panels.gallery.tags.removeNamed": { zh: "移除标签 {tag}", en: "Remove tag {tag}" },
  "panels.gallery.albums.title": { zh: "所属相册", en: "Albums" },
  "panels.gallery.albums.empty": {
    zh: "还没有相册（可在左侧新建）",
    en: "No albums yet (create one on the left)",
  },

  // ── 回收站 ──
  "panels.gallery.trash.loading": { zh: "正在加载回收站…", en: "Loading trash…" },
  "panels.gallery.trash.loadFailed": { zh: "加载回收站失败", en: "Failed to load trash" },
  "panels.gallery.trash.count": { zh: "回收站共 {n} 项", en: "{n} items in Trash" },
  "panels.gallery.trash.empty": { zh: "回收站是空的", en: "Trash is empty" },
  "panels.gallery.trash.emptyHint": {
    zh: "删除的图片会先到这里，可随时恢复",
    en: "Deleted images land here first and can be restored",
  },
  "panels.gallery.trash.deletedAt": { zh: "删除于 {at}", en: "Deleted {at}" },
  "panels.gallery.trash.restore": { zh: "恢复", en: "Restore" },
  "panels.gallery.trash.purge": { zh: "彻底删除", en: "Delete forever" },
  "panels.gallery.trash.purgeAll": { zh: "清空回收站", en: "Empty Trash" },

  // ── 提示条 ──
  "panels.gallery.notice.imported": { zh: "已导入图片", en: "Image imported" },
  "panels.gallery.notice.importDeduped": {
    zh: "图片已存在（已合并元数据）",
    en: "Image already existed (metadata merged)",
  },
  "panels.gallery.notice.addedToAlbum": {
    zh: "已加入相册：{count} 项",
    en: "Added to album: {count}",
  },
  "panels.gallery.notice.tagged": { zh: "已为 {count} 项添加标签", en: "Tagged {count} items" },
  "panels.gallery.notice.deleted": {
    zh: "已移到回收站：{count} 项",
    en: "Moved to Trash: {count}",
  },
  "panels.gallery.notice.albumCreated": {
    zh: "已创建相册「{name}」",
    en: 'Album "{name}" created',
  },
  "panels.gallery.notice.albumDeleted": {
    zh: "相册已删除（{count} 项已移出）",
    en: "Album deleted ({count} items updated)",
  },
  "panels.gallery.notice.tagsAdded": { zh: "已添加标签：{tags}", en: "Tags added: {tags}" },
  "panels.gallery.notice.tagRemoved": { zh: "已移除标签：{tag}", en: "Tag removed: {tag}" },
  "panels.gallery.notice.restored": { zh: "已恢复 {count} 项", en: "Restored {count} items" },
  "panels.gallery.notice.purged": {
    zh: "已彻底删除 {count} 项",
    en: "Permanently deleted {count} items",
  },

  // ── 错误码（gallery/* 与传输层）──
  "panels.gallery.err.loadFailed": { zh: "加载图库失败", en: "Failed to load gallery" },
  "panels.gallery.err.listFailed": { zh: "加载图片列表失败", en: "Failed to load images" },
  "panels.gallery.err.invalidArgument": { zh: "参数无效", en: "Invalid argument" },
  "panels.gallery.err.unsupportedImage": {
    zh: "不支持的图片格式（支持 png/jpg/webp/gif/bmp/avif）",
    en: "Unsupported image format (png/jpg/webp/gif/bmp/avif)",
  },
  "panels.gallery.err.imageTooLarge": {
    zh: "图片过大，无法导入",
    en: "Image is too large to import",
  },
  "panels.gallery.err.fileNotFound": { zh: "图片文件不存在", en: "Image file not found" },
  "panels.gallery.err.assetNotFound": {
    zh: "图片不存在（可能已被删除）",
    en: "Image not found (it may have been deleted)",
  },
  "panels.gallery.err.albumNotFound": { zh: "相册不存在", en: "Album not found" },
  "panels.gallery.err.trashNotFound": { zh: "回收站条目不存在", en: "Trash entry not found" },
  "panels.gallery.err.filesRootUnavailable": {
    zh: "文件库目录不可用",
    en: "Files root is unavailable",
  },
  "panels.gallery.err.modelUnavailable": {
    zh: "未配置可用于图像标注的模型（请在「模型与服务商」设置默认模型）",
    en: "No model configured for captioning (set a default model in Models)",
  },
  "panels.gallery.err.llmUnavailable": {
    zh: "模型服务不可用，无法 AI 打标",
    en: "LLM service unavailable; cannot caption",
  },
  "panels.gallery.err.llmFailed": { zh: "AI 打标失败", en: "AI captioning failed" },
  "panels.gallery.err.attachmentFailed": {
    zh: "图片附件保存失败",
    en: "Failed to store the image attachment",
  },
  "panels.gallery.err.notReady": { zh: "图库服务尚未就绪", en: "Gallery service is not ready yet" },
  "panels.gallery.err.internal": { zh: "图库服务内部错误", en: "Gallery service internal error" },
  "panels.gallery.err.badResponse": { zh: "内核返回格式异常", en: "Unexpected kernel response" },
  "panels.gallery.err.ingestFailed": { zh: "导入失败", en: "Import failed" },
  "panels.gallery.err.emptyTags": { zh: "请输入至少一个标签", en: "Enter at least one tag" },
  "panels.gallery.err.kernelNotReady": {
    zh: "内核尚未就绪或连接中断",
    en: "Kernel not ready or connection lost",
  },
  "panels.gallery.err.generic": { zh: "操作失败：{message}", en: "Operation failed: {message}" },
};
