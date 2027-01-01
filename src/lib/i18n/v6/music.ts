// lib/i18n/v6/music.ts — 0.6.0 音乐/播客面板（music）文案分片（FC-15；key 前缀 panel.music.*，只增不删）。
// 归属：W9-C。zh-CN 默认、en 兜底；接线：`src/lib/i18n/index.ts` 由 W9 收尾统一登记 musicV6Messages
// （共享文件，本代理不改；面板内 `i18n.ts` 未注册时回退到本分片直接取值）。

export const musicV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 通用 ──
  "panel.music.title": { zh: "音乐", en: "Music" },
  "panel.music.subtitle": { zh: "本地音乐库与播客", en: "Local music library & podcasts" },
  "panel.music.loading": { zh: "正在加载音乐库…", en: "Loading music library…" },
  "panel.music.retry": { zh: "重试", en: "Retry" },
  "panel.music.badge.missing": { zh: "缺失", en: "Missing" },

  // ── 左侧资料库导航 ──
  "panel.music.nav.label": { zh: "音乐资料库", en: "Music library" },
  "panel.music.nav.tracks": { zh: "歌曲", en: "Songs" },
  "panel.music.nav.albums": { zh: "专辑", en: "Albums" },
  "panel.music.nav.artists": { zh: "艺人", en: "Artists" },
  "panel.music.nav.playlists": { zh: "歌单", en: "Playlists" },
  "panel.music.nav.podcasts": { zh: "播客", en: "Podcasts" },
  "panel.music.nav.folders": { zh: "文件夹", en: "Folders" },

  // ── 空态 ──
  "panel.music.empty.title": { zh: "还没有音乐", en: "No music yet" },
  "panel.music.empty.hint": {
    zh: "添加音乐文件夹后扫描本地歌曲（mp3 / flac / wav / ogg / m4a）",
    en: "Add a music folder to scan local tracks (mp3 / flac / wav / ogg / m4a)",
  },
  "panel.music.empty.addFolder": { zh: "添加音乐文件夹", en: "Add music folder" },

  // ── 文件夹 ──
  "panel.music.folder.placeholder": {
    zh: "输入音乐文件夹的绝对路径（如 D:\\Music）",
    en: "Absolute path of a music folder (e.g. D:\\Music)",
  },
  "panel.music.folder.inputLabel": { zh: "音乐文件夹路径", en: "Music folder path" },
  "panel.music.folder.add": { zh: "扫描文件夹", en: "Scan folder" },
  "panel.music.folder.scanning": { zh: "正在扫描…", en: "Scanning…" },
  "panel.music.folder.scanProgress": {
    zh: "扫描中 {processed}/{total}",
    en: "Scanning {processed}/{total}",
  },
  "panel.music.folder.none": { zh: "尚未登记音乐文件夹", en: "No music folders yet" },
  "panel.music.folder.remove": { zh: "移除文件夹", en: "Remove folder" },
  "panel.music.folder.scanned": {
    zh: "扫描完成：新增 {added}，更新 {updated}，跳过 {skipped}",
    en: "Scan complete: {added} added, {updated} updated, {skipped} skipped",
  },
  "panel.music.folder.pickGap": {
    zh: "宿主暂无目录选择器，请粘贴文件夹路径（将先校验其存在且为文件夹）",
    en: "No native folder picker yet — paste a folder path (it is checked before scanning)",
  },
  "panel.music.folder.invalid": { zh: "请输入文件夹路径", en: "Enter a folder path" },
  "panel.music.folder.notDir": {
    zh: "该路径不存在或不是文件夹",
    en: "That path does not exist or is not a folder",
  },
  "panel.music.folder.checkFailed": {
    zh: "无法校验该路径（宿主文件接口失败）",
    en: "Could not verify the path (host fs failed)",
  },

  // ── 中间列表 / 网格 ──
  "panel.music.search.placeholder": {
    zh: "搜索歌曲 / 艺人 / 专辑",
    en: "Search songs / artists / albums",
  },
  "panel.music.search.label": { zh: "搜索音乐", en: "Search music" },
  "panel.music.sort.label": { zh: "排序", en: "Sort" },
  "panel.music.sort.default": { zh: "默认", en: "Default" },
  "panel.music.sort.title": { zh: "标题", en: "Title" },
  "panel.music.sort.artist": { zh: "艺人", en: "Artist" },
  "panel.music.sort.album": { zh: "专辑", en: "Album" },
  "panel.music.sort.addedAt": { zh: "添加时间", en: "Date added" },
  "panel.music.sort.duration": { zh: "时长", en: "Duration" },
  "panel.music.col.title": { zh: "标题", en: "Title" },
  "panel.music.col.artist": { zh: "艺人", en: "Artist" },
  "panel.music.col.album": { zh: "专辑", en: "Album" },
  "panel.music.col.duration": { zh: "时长", en: "Duration" },
  "panel.music.col.actions": { zh: "操作", en: "Actions" },
  "panel.music.action.play": { zh: "播放", en: "Play" },
  "panel.music.action.playAll": { zh: "播放全部", en: "Play all" },
  "panel.music.action.playNext": { zh: "下一首播放", en: "Play next" },
  "panel.music.action.addToPlaylist": { zh: "加入歌单", en: "Add to playlist" },
  "panel.music.action.queue": { zh: "加入队列", en: "Add to queue" },
  "panel.music.action.removeFromPlaylist": { zh: "从歌单移除", en: "Remove from playlist" },
  "panel.music.action.back": { zh: "返回", en: "Back" },
  "panel.music.action.open": { zh: "打开", en: "Open" },
  "panel.music.tracks.empty": { zh: "没有匹配的歌曲", en: "No matching songs" },
  "panel.music.tracks.count": { zh: "{count} 首", en: "{count} songs" },
  "panel.music.albums.empty": { zh: "还没有专辑", en: "No albums yet" },
  "panel.music.artists.empty": { zh: "还没有艺人", en: "No artists yet" },
  "panel.music.albums.meta": { zh: "{count} 首 · {duration}", en: "{count} tracks · {duration}" },
  "panel.music.artists.meta": {
    zh: "{albums} 张专辑 · {tracks} 首",
    en: "{albums} albums · {tracks} tracks",
  },

  // ── 歌单 ──
  "panel.music.playlists.empty": { zh: "还没有歌单", en: "No playlists yet" },
  "panel.music.playlists.newPlaceholder": { zh: "新歌单名称", en: "New playlist name" },
  "panel.music.playlists.newLabel": { zh: "歌单名称", en: "Playlist name" },
  "panel.music.playlists.create": { zh: "新建歌单", en: "New playlist" },
  "panel.music.playlists.delete": { zh: "删除歌单", en: "Delete playlist" },
  "panel.music.playlists.count": { zh: "{count} 首", en: "{count} songs" },
  "panel.music.playlists.choose": { zh: "选择歌单", en: "Choose playlist" },
  "panel.music.playlists.added": { zh: "已加入歌单", en: "Added to playlist" },

  // ── 播客 ──
  "panel.music.podcasts.empty": { zh: "还没有订阅播客", en: "No podcast subscriptions yet" },
  "panel.music.podcasts.feedPlaceholder": {
    zh: "播客 RSS 地址（https://…）",
    en: "Podcast feed URL (https://…)",
  },
  "panel.music.podcasts.feedLabel": { zh: "播客 RSS 地址", en: "Podcast feed URL" },
  "panel.music.podcasts.subscribe": { zh: "订阅播客", en: "Subscribe" },
  "panel.music.podcasts.refresh": { zh: "刷新", en: "Refresh" },
  "panel.music.podcasts.unsubscribe": { zh: "取消订阅", en: "Unsubscribe" },
  "panel.music.podcasts.episodes": { zh: "{count} 期", en: "{count} episodes" },
  "panel.music.podcasts.episodesEmpty": { zh: "该播客暂无剧集", en: "No episodes yet" },
  "panel.music.podcasts.download": { zh: "下载", en: "Download" },
  "panel.music.podcasts.downloaded": { zh: "已下载", en: "Downloaded" },
  "panel.music.podcasts.markPlayed": { zh: "标记已播放", en: "Mark played" },
  "panel.music.podcasts.played": { zh: "已播放", en: "Played" },
  "panel.music.podcasts.onlineHint": {
    zh: "未下载的剧集将尝试在线播放；受宿主媒体策略限制时请先下载到本地",
    en: "Episodes not downloaded play from their remote URL; download first if the host media policy blocks it",
  },

  // ── 右侧 Inspector：队列 + 歌词 ──
  "panel.music.inspector.label": { zh: "播放队列与歌词", en: "Queue & lyrics" },
  "panel.music.queue.title": { zh: "播放队列", en: "Play queue" },
  "panel.music.queue.empty": { zh: "队列为空", en: "Queue is empty" },
  "panel.music.queue.nowPlaying": { zh: "正在播放", en: "Now playing" },
  "panel.music.lyrics.title": { zh: "歌词", en: "Lyrics" },
  "panel.music.lyrics.empty": { zh: "暂无歌词", en: "No lyrics" },
  "panel.music.lyrics.loading": { zh: "正在加载歌词…", en: "Loading lyrics…" },
  "panel.music.lyrics.source.lrc": { zh: "LRC", en: "LRC" },
  "panel.music.lyrics.source.embedded": { zh: "内嵌歌词", en: "Embedded" },

  // ── 底部传输条 ──
  "panel.music.transport.label": { zh: "播放控制", en: "Playback controls" },
  "panel.music.transport.prev": { zh: "上一首", en: "Previous" },
  "panel.music.transport.next": { zh: "下一首", en: "Next" },
  "panel.music.transport.play": { zh: "播放", en: "Play" },
  "panel.music.transport.pause": { zh: "暂停", en: "Pause" },
  "panel.music.transport.seek": { zh: "播放进度", en: "Seek" },
  "panel.music.transport.volume": { zh: "音量", en: "Volume" },
  "panel.music.transport.mode": { zh: "播放模式", en: "Playback mode" },
  "panel.music.transport.mode.order": { zh: "顺序播放", en: "In order" },
  "panel.music.transport.mode.shuffle": { zh: "随机播放", en: "Shuffle" },
  "panel.music.transport.mode.repeat-all": { zh: "列表循环", en: "Repeat all" },
  "panel.music.transport.mode.repeat-one": { zh: "单曲循环", en: "Repeat one" },
  "panel.music.transport.sleep": { zh: "睡眠定时", en: "Sleep timer" },
  "panel.music.transport.sleepOff": { zh: "关闭", en: "Off" },
  "panel.music.transport.sleepMinutes": { zh: "{minutes} 分钟", en: "{minutes} min" },
  "panel.music.transport.sleepRemaining": { zh: "剩余 {time}", en: "{time} left" },
  "panel.music.transport.close": { zh: "停止播放", en: "Stop playback" },

  // ── 错误码文案 ──
  "panel.music.err.prefix": { zh: "操作失败", en: "Action failed" },
  "panel.music.err.scanBusy": {
    zh: "已有扫描在进行，请稍候再试",
    en: "A scan is already running, try again shortly",
  },
  "panel.music.err.folderNotFound": {
    zh: "文件夹不存在或无法读取",
    en: "Folder does not exist or cannot be read",
  },
  "panel.music.err.feedFetch": { zh: "拉取播客订阅失败", en: "Failed to fetch podcast feed" },
  "panel.music.err.feedParse": { zh: "播客订阅源解析失败", en: "Failed to parse podcast feed" },
  "panel.music.err.download": { zh: "剧集下载失败", en: "Episode download failed" },
  "panel.music.err.playlistNotFound": { zh: "歌单不存在", en: "Playlist not found" },
  "panel.music.err.trackNotFound": { zh: "歌曲不存在", en: "Track not found" },
  "panel.music.err.notReady": { zh: "音乐内核尚未就绪", en: "Music kernel is not ready yet" },
};
