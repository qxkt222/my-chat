// lib/i18n/v6/video.ts — 0.6.0 视频/播放器面板（video）文案分片（FC-15；key 前缀 panel.video.*，只增不删）。
// 归属：W9-C。zh-CN 默认、en 兜底；接线：`src/lib/i18n/index.ts` 由 W9 收尾统一登记 videoV6Messages
// （共享文件，本代理不改；面板内 `i18n.ts` 未注册时回退到本分片直接取值）。

export const videoV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 通用 ──
  "panel.video.title": { zh: "视频", en: "Video" },
  "panel.video.subtitle": { zh: "本地视频库与播放器", en: "Local video library & player" },
  "panel.video.loading": { zh: "正在加载视频库…", en: "Loading video library…" },
  "panel.video.retry": { zh: "重试", en: "Retry" },
  "panel.video.badge.watched": { zh: "已看完", en: "Watched" },
  "panel.video.badge.missing": { zh: "缺失", en: "Missing" },

  // ── 空态 ──
  "panel.video.empty.title": { zh: "还没有视频", en: "No videos yet" },
  "panel.video.empty.hint": {
    zh: "添加视频文件或扫描文件夹，建立本地海报墙（mp4 / webm / mkv / mov）",
    en: "Add a video file or scan a folder to build your poster wall (mp4 / webm / mkv / mov)",
  },
  "panel.video.empty.addFile": { zh: "添加视频", en: "Add video" },
  "panel.video.empty.scanFolder": { zh: "扫描文件夹", en: "Scan folder" },

  // ── 左侧资料库 ──
  "panel.video.nav.label": { zh: "视频资料库", en: "Video library" },
  "panel.video.nav.all": { zh: "全部", en: "All" },
  "panel.video.nav.recent": { zh: "最近添加", en: "Recently added" },
  "panel.video.nav.continue": { zh: "继续观看", en: "Continue watching" },
  "panel.video.nav.watched": { zh: "已看完", en: "Watched" },
  "panel.video.nav.unwatched": { zh: "未看完", en: "Unwatched" },
  "panel.video.nav.tags": { zh: "标签", en: "Tags" },
  "panel.video.nav.allTags": { zh: "全部标签", en: "All tags" },
  "panel.video.nav.playlists": { zh: "片单", en: "Playlists" },
  "panel.video.nav.folders": { zh: "文件夹", en: "Folders" },

  // ── 工具栏 / 网格 ──
  "panel.video.search.placeholder": { zh: "搜索标题或标签", en: "Search titles or tags" },
  "panel.video.search.label": { zh: "搜索视频", en: "Search videos" },
  "panel.video.sort.label": { zh: "排序", en: "Sort" },
  "panel.video.sort.default": { zh: "默认", en: "Default" },
  "panel.video.sort.title": { zh: "标题", en: "Title" },
  "panel.video.sort.addedAt": { zh: "添加时间", en: "Date added" },
  "panel.video.sort.lastPlayedAt": { zh: "最近播放", en: "Last played" },
  "panel.video.sort.duration": { zh: "时长", en: "Duration" },
  "panel.video.sort.size": { zh: "大小", en: "Size" },
  "panel.video.order.label": { zh: "排序方向", en: "Order" },
  "panel.video.order.default": { zh: "默认", en: "Default" },
  "panel.video.order.asc": { zh: "升序", en: "Ascending" },
  "panel.video.order.desc": { zh: "降序", en: "Descending" },
  "panel.video.action.addFile": { zh: "添加视频", en: "Add video" },
  "panel.video.action.scanFolder": { zh: "扫描文件夹", en: "Scan folder" },
  "panel.video.action.refresh": { zh: "刷新", en: "Refresh" },
  "panel.video.grid.empty": { zh: "该视图下没有视频", en: "No videos in this view" },
  "panel.video.grid.count": { zh: "{count} 个视频", en: "{count} videos" },

  // ── 文件夹 ──
  "panel.video.folder.placeholder": {
    zh: "输入视频文件夹的绝对路径（如 D:\\Videos）",
    en: "Absolute path of a video folder (e.g. D:\\Videos)",
  },
  "panel.video.folder.inputLabel": { zh: "视频文件夹路径", en: "Video folder path" },
  "panel.video.folder.scanning": { zh: "正在扫描…", en: "Scanning…" },
  "panel.video.folder.scanned": {
    zh: "扫描完成：新增 {added}，更新 {updated}，跳过 {skipped}",
    en: "Scan complete: {added} added, {updated} updated, {skipped} skipped",
  },
  "panel.video.folder.none": { zh: "尚未登记视频文件夹", en: "No video folders yet" },
  "panel.video.folder.remove": { zh: "移除", en: "Remove" },
  "panel.video.folder.pickGap": {
    zh: "宿主暂无目录选择器，请粘贴文件夹路径（将先校验其存在且为文件夹）",
    en: "No native folder picker yet — paste a folder path (it is checked before scanning)",
  },
  "panel.video.folder.invalid": { zh: "请输入文件夹路径", en: "Enter a folder path" },
  "panel.video.folder.notDir": {
    zh: "该路径不存在或不是文件夹",
    en: "That path does not exist or is not a folder",
  },
  "panel.video.folder.checkFailed": {
    zh: "无法校验该路径（宿主文件接口失败）",
    en: "Could not verify the path (host fs failed)",
  },

  // ── 片单 ──
  "panel.video.playlists.empty": { zh: "还没有片单", en: "No playlists yet" },
  "panel.video.playlists.newPlaceholder": { zh: "新片单名称", en: "New playlist name" },
  "panel.video.playlists.newLabel": { zh: "片单名称", en: "Playlist name" },
  "panel.video.playlists.create": { zh: "新建片单", en: "New playlist" },
  "panel.video.playlists.delete": { zh: "删除片单", en: "Delete playlist" },
  "panel.video.playlists.count": { zh: "{count} 部", en: "{count} items" },
  "panel.video.playlists.choose": { zh: "选择片单", en: "Choose playlist" },
  "panel.video.playlists.add": { zh: "加入片单", en: "Add to playlist" },
  "panel.video.playlists.added": { zh: "已加入片单", en: "Added to playlist" },
  "panel.video.playlists.remove": { zh: "移出片单", en: "Remove from playlist" },

  // ── 播放页 ──
  "panel.video.player.back": { zh: "返回", en: "Back" },
  "panel.video.player.play": { zh: "播放", en: "Play" },
  "panel.video.player.pause": { zh: "暂停", en: "Pause" },
  "panel.video.player.seek": { zh: "播放进度", en: "Seek" },
  "panel.video.player.rate": { zh: "倍速", en: "Speed" },
  "panel.video.player.fullscreen": { zh: "全屏", en: "Fullscreen" },
  "panel.video.player.pip": { zh: "画中画小窗", en: "Picture-in-picture" },
  "panel.video.player.capture": { zh: "截帧到图库", en: "Capture frame to gallery" },
  "panel.video.player.capturing": { zh: "截帧中…", en: "Capturing…" },
  "panel.video.player.markWatched": { zh: "标记已看完", en: "Mark watched" },
  "panel.video.player.markUnwatched": { zh: "标记未看完", en: "Mark unwatched" },
  "panel.video.player.autoplay": { zh: "连播", en: "Autoplay next" },
  "panel.video.player.subtitle": { zh: "字幕", en: "Subtitles" },
  "panel.video.player.subtitleOff": { zh: "关闭", en: "Off" },
  "panel.video.player.subtitleRescan": { zh: "重新扫描字幕", en: "Rescan subtitles" },
  "panel.video.player.subtitleEmpty": {
    zh: "未找到同名字幕文件（.srt / .vtt / .ass）",
    en: "No sibling subtitle files found (.srt / .vtt / .ass)",
  },
  "panel.video.player.subtitleDelay": { zh: "字幕延迟", en: "Subtitle delay" },
  "panel.video.player.subtitleDelayMinus": { zh: "字幕 -0.5s", en: "Subtitle -0.5s" },
  "panel.video.player.subtitleDelayPlus": { zh: "字幕 +0.5s", en: "Subtitle +0.5s" },
  "panel.video.player.subtitlePlain": {
    zh: "纯文本字幕（ASS 转纯文本，仅显示内容）",
    en: "Plain-text subtitle (ASS converted to text only)",
  },
  "panel.video.player.titleLabel": { zh: "标题", en: "Title" },
  "panel.video.player.titleSave": { zh: "保存标题", en: "Save title" },
  "panel.video.player.tagsLabel": { zh: "标签（逗号分隔）", en: "Tags (comma separated)" },
  "panel.video.player.tagsSave": { zh: "保存标签", en: "Save tags" },
  "panel.video.player.probe": { zh: "重新探测", en: "Probe" },
  "panel.video.player.remove": { zh: "移除视频", en: "Remove video" },
  "panel.video.player.queue": { zh: "播放队列", en: "Play queue" },
  "panel.video.player.queueHint": { zh: "按当前列表顺序连播", en: "Plays in current list order" },
  "panel.video.player.resumed": { zh: "从 {time} 继续播放", en: "Resuming at {time}" },
  "panel.video.player.pipOpened": {
    zh: "已打开画中画小窗",
    en: "Picture-in-picture window opened",
  },
  "panel.video.player.captureFailed": {
    zh: "无法读取视频画面（尚未解码或浏览器不支持该编码）",
    en: "Could not read the video frame (not decoded yet or codec unsupported)",
  },
  "panel.video.player.unsupported": {
    zh: "浏览器可能不支持该编码，可尝试用 ffmpeg 转码后播放",
    en: "This codec may be unsupported here; transcode with ffmpeg and retry",
  },

  // ── 提示 / 错误 ──
  "panel.video.notice.added": { zh: "已添加视频：{title}", en: "Video added: {title}" },
  "panel.video.notice.captured": {
    zh: "已截帧存入图库（{id}）",
    en: "Frame saved to gallery ({id})",
  },
  "panel.video.err.prefix": { zh: "操作失败", en: "Action failed" },
  "panel.video.err.unsupported": { zh: "不支持的文件类型", en: "Unsupported file type" },
  "panel.video.err.pathNotFound": { zh: "路径不存在", en: "Path not found" },
  "panel.video.err.notFound": { zh: "视频不存在", en: "Video not found" },
  "panel.video.err.playlistNotFound": { zh: "片单不存在", en: "Playlist not found" },
  "panel.video.err.subtitleNotFound": {
    zh: "字幕文件不可读或未登记",
    en: "Subtitle file is unreadable or not registered",
  },
  "panel.video.err.filesRoot": { zh: "文件根目录不可用", en: "Files root is unavailable" },
  "panel.video.err.notReady": { zh: "视频内核尚未就绪", en: "Video kernel is not ready yet" },
  "panel.video.err.invalidArgument": { zh: "参数无效", en: "Invalid argument" },
  "panel.video.err.captureInvalid": { zh: "截帧图像无效", en: "Captured frame is invalid" },
  "panel.video.err.pipFailed": {
    zh: "打开画中画小窗失败",
    en: "Failed to open picture-in-picture window",
  },

  // ── 迷你（画中画）路由 #/video?mini=<id> ──
  "panel.video.mini.title": { zh: "画中画播放", en: "Mini player" },
  "panel.video.mini.loading": { zh: "正在加载…", en: "Loading…" },
};
