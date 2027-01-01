// lib/i18n/v6/memory.ts — 0.6.0 memory 面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 key 不删）。
// 范围：src/panels/memory/**（记忆 CRUD / 标签与权重 / 检索预览 / 记忆图谱）。
// 前缀 panel.memory.* 与旧分片（memory.*）无冲突；键只增不删；zh-CN 默认、en 兜底。

export const memoryV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 面板头 / 通用 ──
  "panel.memory.title": { zh: "记忆", en: "Memory" },
  "panel.memory.subtitle": {
    zh: "长期记忆的增删改查、标签与权重、检索预览与记忆图谱",
    en: "Long-term memory CRUD, tags and weight, retrieval preview and memory graph",
  },
  "panel.memory.tabsLabel": { zh: "记忆分区", en: "Memory sections" },
  "panel.memory.tab.list": { zh: "记忆库", en: "Memories" },
  "panel.memory.tab.search": { zh: "检索预览", en: "Retrieval" },
  "panel.memory.tab.graph": { zh: "记忆图谱", en: "Memory graph" },
  "panel.memory.loading": { zh: "正在加载…", en: "Loading…" },
  "panel.memory.retry": { zh: "重试", en: "Retry" },
  "panel.memory.refresh": { zh: "刷新", en: "Refresh" },
  "panel.memory.save": { zh: "保存", en: "Save" },
  "panel.memory.cancel": { zh: "取消", en: "Cancel" },
  "panel.memory.delete": { zh: "删除", en: "Delete" },
  "panel.memory.edit": { zh: "编辑", en: "Edit" },
  "panel.memory.actionFailed": { zh: "操作失败：{message}", en: "Action failed: {message}" },
  "panel.memory.loadFailed": { zh: "加载失败", en: "Failed to load" },

  // ── 统计 / 持久化来源 ──
  "panel.memory.stats.total": { zh: "共 {n} 条记忆", en: "{n} memories" },
  "panel.memory.stats.enabled": { zh: "已启用 {n}", en: "{n} enabled" },
  "panel.memory.stats.disabled": { zh: "已停用 {n}", en: "{n} disabled" },
  "panel.memory.stats.tags": { zh: "{n} 个标签", en: "{n} tags" },
  "panel.memory.source.title": { zh: "持久化来源", en: "Persistence source" },
  "panel.memory.source.desc": {
    zh: "DSH 存储域 mychat_memory · memories 表（每条记录独立文件，updatedAt 降序）",
    en: "DSH storage domain mychat_memory · memories table (per-record files, updatedAt desc)",
  },
  "panel.memory.source.embedding": {
    zh: "关键词向量（256 维 f32，按内容重算）",
    en: "Keyword vector (256-d f32, recomputed from content)",
  },
  "panel.memory.reembed.button": { zh: "修复缺失向量", en: "Repair missing vectors" },
  "panel.memory.reembed.done": {
    zh: "已修复：共 {total} 条，更新 {updated}，跳过 {skipped}",
    en: "Repaired: total {total}, updated {updated}, skipped {skipped}",
  },

  // ── 降级 / 类型化错误 ──
  "panel.memory.degrade.kernel.title": { zh: "内核暂不可用", en: "Kernel unavailable" },
  "panel.memory.degrade.kernel.desc": {
    zh: "内核正在启动或已断开，稍后重试。",
    en: "The kernel is starting or disconnected. Try again shortly.",
  },
  "panel.memory.degrade.store.title": { zh: "记忆存储不可用", en: "Memory store unavailable" },
  "panel.memory.degrade.store.desc": {
    zh: "mychat_memory 存储域未能打开；数据未被改动，请重试或检查内核状态。",
    en: "The mychat_memory storage domain could not be opened; no data was changed. Retry or check the kernel status.",
  },
  "panel.memory.degrade.schemaTooNew.title": {
    zh: "数据由更新版本写入",
    en: "Data written by a newer version",
  },
  "panel.memory.degrade.schemaTooNew.desc": {
    zh: "只读模式：请升级应用后再修改记忆。",
    en: "Read-only: upgrade the app before modifying memories.",
  },

  // ── 记忆库 tab ──
  "panel.memory.list.filterPlaceholder": { zh: "过滤记忆内容…", en: "Filter memories…" },
  "panel.memory.list.new": { zh: "新建记忆", en: "New memory" },
  "panel.memory.list.empty.title": { zh: "还没有记忆", en: "No memories yet" },
  "panel.memory.list.empty.desc": {
    zh: "新建一条记忆，或在对话中让助手记住某件事。",
    en: "Create a memory or ask the assistant to remember something in chat.",
  },
  "panel.memory.list.emptyFiltered": {
    zh: "没有符合筛选条件的记忆",
    en: "No memories match the filter",
  },
  "panel.memory.list.content": { zh: "内容", en: "Content" },
  "panel.memory.list.contentPlaceholder": {
    zh: "例如：用户偏好简洁的中文回答",
    en: "e.g. Prefers concise answers",
  },
  "panel.memory.list.tags": { zh: "标签", en: "Tags" },
  "panel.memory.list.tagsPlaceholder": {
    zh: "用逗号分隔，例如：偏好, 工作",
    en: "Comma separated, e.g. preference, work",
  },
  "panel.memory.list.weight": { zh: "权重", en: "Weight" },
  "panel.memory.list.weightHint": {
    zh: "权重 > 1 的记忆在检索中按 1.2 倍重要度加权",
    en: "Weight > 1 scores with a 1.2× importance factor",
  },
  "panel.memory.list.enabled": { zh: "启用", en: "Enabled" },
  "panel.memory.list.disabled": { zh: "停用", en: "Disabled" },
  "panel.memory.list.toggleLabel": { zh: "启用记忆", en: "Enable memory" },
  "panel.memory.list.contentRequired": { zh: "请填写记忆内容", en: "Content is required" },
  "panel.memory.list.weightInvalid": {
    zh: "权重必须是正数",
    en: "Weight must be a positive number",
  },
  "panel.memory.list.created": { zh: "已新建记忆", en: "Memory created" },
  "panel.memory.list.updated": { zh: "已更新记忆", en: "Memory updated" },
  "panel.memory.list.deleted": { zh: "已删除记忆 {id}", en: "Deleted memory {id}" },
  "panel.memory.list.deleteConfirm": { zh: "确认删除", en: "Confirm delete" },
  "panel.memory.list.filterTag": { zh: "标签筛选", en: "Filter by tag" },
  "panel.memory.list.filterAll": { zh: "全部", en: "All" },
  "panel.memory.list.noTags": { zh: "无标签", en: "No tags" },
  "panel.memory.list.editTitle": { zh: "编辑记忆", en: "Edit memory" },
  "panel.memory.list.newTitle": { zh: "新建记忆", en: "New memory" },
  "panel.memory.list.updatedAt": { zh: "更新于 {time}", en: "Updated {time}" },
  "panel.memory.list.weightShort": { zh: "权重 {w}", en: "Weight {w}" },
  "panel.memory.list.recordId": { zh: "记录 ID：{id}", en: "Record ID: {id}" },
  "panel.memory.list.hasEmbedding": { zh: "向量：已生成", en: "Vector: embedded" },
  "panel.memory.list.noEmbedding": { zh: "向量：缺失", en: "Vector: missing" },

  // ── 检索预览 tab ──
  "panel.memory.search.title": { zh: "检索预览", en: "Retrieval preview" },
  "panel.memory.search.subtitle": {
    zh: "查询 → 命中记忆、相似度与得分（余弦 × 新鲜度 × 重要度）。",
    en: "Query → hit memories with similarity and score (cosine × freshness × importance).",
  },
  "panel.memory.search.query": { zh: "查询", en: "Query" },
  "panel.memory.search.queryPlaceholder": { zh: "输入要检索的内容…", en: "Enter a query…" },
  "panel.memory.search.queryRequired": { zh: "请输入查询内容", en: "Enter a query" },
  "panel.memory.search.topK": { zh: "返回条数", en: "Top K" },
  "panel.memory.search.topKInvalid": {
    zh: "返回条数需为 1..100 的整数",
    en: "Top K must be an integer 1..100",
  },
  "panel.memory.search.tags": { zh: "标签过滤（任一命中）", en: "Tags (any match)" },
  "panel.memory.search.includeDisabled": { zh: "包含已停用", en: "Include disabled" },
  "panel.memory.search.run": { zh: "检索", en: "Search" },
  "panel.memory.search.running": { zh: "检索中…", en: "Searching…" },
  "panel.memory.search.results": { zh: "命中 {n} 条", en: "{n} hits" },
  "panel.memory.search.noHit": { zh: "未命中任何记忆", en: "No matching memory" },
  "panel.memory.search.score": { zh: "得分", en: "Score" },
  "panel.memory.search.similarity": { zh: "相似度", en: "Similarity" },
  "panel.memory.search.weight": { zh: "权重", en: "Weight" },
  "panel.memory.search.updatedAt": { zh: "更新于 {time}", en: "Updated {time}" },
  "panel.memory.search.note": {
    zh: "内核只返回关键词向量相似度与得分（不含 embedding 字节）。",
    en: "The kernel returns keyword-vector similarity and score only (no embedding bytes).",
  },

  // ── 记忆图谱 tab ──
  "panel.memory.graph.title": { zh: "记忆图谱", en: "Memory graph" },
  "panel.memory.graph.subtitle": {
    zh: "从记忆内容（引号内名称、关系句）与重复标签共现提取的只读关系图。",
    en: "Read-only relation graph extracted from memory text (quoted names, relation sentences) and repeated tags.",
  },
  "panel.memory.graph.empty.title": { zh: "图谱为空", en: "Empty graph" },
  "panel.memory.graph.empty.desc": {
    zh: "当记忆中出现「A 是 B 的 仇人」这类关系句、引号内名称或重复出现的标签时，会在这里显示节点与连线。",
    en: "Nodes and edges appear when memories contain relation sentences, quoted names or repeated tags.",
  },
  "panel.memory.graph.nodes": { zh: "节点 {n}", en: "{n} nodes" },
  "panel.memory.graph.edges": { zh: "连线 {n}", en: "{n} edges" },
  "panel.memory.graph.kind.person": { zh: "人物", en: "Person" },
  "panel.memory.graph.kind.place": { zh: "话题", en: "Topic" },
  "panel.memory.graph.kind.edge": { zh: "关系", en: "Relation" },
  "panel.memory.graph.aria": {
    zh: "记忆图谱：{nodes} 个节点，{edges} 条连线",
    en: "Memory graph: {nodes} nodes, {edges} edges",
  },
  "panel.memory.graph.maxNodes": { zh: "最多显示 {n} 个节点", en: "Up to {n} nodes" },
  "panel.memory.graph.relationTitle": {
    zh: "{from} → {to}（{relation}）",
    en: "{from} → {to} ({relation})",
  },
};
