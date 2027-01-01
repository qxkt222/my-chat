// lib/i18n/v6/games.ts — 0.6.0 小游戏面板新增文案分片（FC-15：新 key 进 v6/<area>.ts；旧 games.* 1327 内 key 不删）。
// 仅放 0.6.0 新壳 games 面板/游戏商店新增的文案；通用旧 key（games.title / games.best / games.action.* 等）
// 仍在 lib/i18n/games.ts（已注册进 lib/i18n/index.ts），面板直接经 props.i18n.t 取用。
// 键前缀 games.panel.* 与旧 games.* 不冲突；zh 默认、en 兜底。

export const gamesV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板首页 ──
  "games.panel.loading": { zh: "正在加载游戏数据…", en: "Loading game data…" },
  "games.panel.loadFailed": {
    zh: "加载游戏数据失败：{error}",
    en: "Failed to load game data: {error}",
  },
  "games.panel.degraded": {
    zh: "内核暂不可用：分数、存档与键位只保存在本次会话中，不会写入磁盘。",
    en: "Kernel unavailable: scores, saves and key bindings are kept in memory for this session only.",
  },
  "games.panel.retry": { zh: "重试", en: "Retry" },
  "games.panel.searchPlaceholder": { zh: "搜索小游戏…", en: "Search games…" },
  "games.panel.allCategories": { zh: "全部", en: "All" },
  "games.panel.noMatch": { zh: "没有匹配的小游戏", en: "No matching games" },
  "games.panel.noMatchDesc": { zh: "换个关键词或分类试试", en: "Try another keyword or category" },
  "games.panel.builtinSection": { zh: "内置游戏", en: "Built-in games" },
  "games.panel.count": { zh: "{n} 款", en: "{n} games" },
  "games.panel.import": { zh: "导入游戏", en: "Import game" },
  "games.panel.export": { zh: "导出", en: "Export" },
  "games.panel.exportAria": { zh: "导出游戏 {name}", en: "Export game {name}" },
  "games.panel.deleteAria": { zh: "删除游戏 {name}", en: "Delete game {name}" },
  "games.panel.playAria": { zh: "开始游戏 {name}", en: "Play {name}" },
  "games.panel.currentRecord": {
    zh: "最高 {best} · {plays} 次",
    en: "Best {best} · {plays} plays",
  },
  "games.panel.neverPlayed": { zh: "尚未游玩", en: "Not played yet" },

  // ── 分类 ──
  "games.panel.category.arcade": { zh: "街机", en: "Arcade" },
  "games.panel.category.puzzle": { zh: "益智", en: "Puzzle" },
  "games.panel.category.board": { zh: "棋类", en: "Board" },
  "games.panel.category.word": { zh: "文字", en: "Word" },
  "games.panel.category.card": { zh: "纸牌", en: "Card" },
  "games.panel.category.casual": { zh: "休闲", en: "Casual" },

  // ── 独立窗口 ──
  "games.panel.standaloneMissing": {
    zh: "找不到要游玩的游戏：{id}",
    en: "Game not found: {id}",
  },
  "games.panel.standaloneLoading": { zh: "正在载入游戏…", en: "Loading game…" },
  "games.panel.closeWindow": { zh: "关闭窗口", en: "Close window" },

  // ── 用户游戏 ──
  "games.panel.userSection": { zh: "自定义游戏", en: "Custom games" },
  "games.panel.userCount": { zh: "{n} 款自定义游戏", en: "{n} custom games" },
  "games.panel.deleteConfirmTitle": { zh: "删除自定义游戏", en: "Delete custom game" },
  "games.panel.removeDataHint": {
    zh: "同时清除该游戏的分数、存档与键位",
    en: "Also clears its scores, saves and key bindings",
  },
};
