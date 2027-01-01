// lib/i18n/v6/translate.ts — 0.6.0 翻译面板文案分片（FC-15：新 key 进 v6/<area>.ts；旧 1327 key 不删）。
// 范围：panels.translate.*（W7-C translate 面板）。键只增不删；zh-CN 默认、en 兜底。
// 注：旧 translate.*（引擎设置抽屉）key 仍在 chat.ts 中保留；本面板使用新命名空间。

export const translateV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 标题 / 三态 ──
  "panels.translate.title": { zh: "翻译", en: "Translate" },
  "panels.translate.subtitle": {
    zh: "双栏翻译工作区 · 分块、并发与重试由内核翻译引擎完成",
    en: "Side-by-side translation · chunking, concurrency and retries run in the kernel",
  },
  "panels.translate.loading": { zh: "正在加载翻译引擎…", en: "Loading translation engines…" },
  "panels.translate.loadFailed": {
    zh: "加载翻译配置失败",
    en: "Failed to load translation settings",
  },
  "panels.translate.retry": { zh: "重试", en: "Retry" },

  // ── 工具栏 ──
  "panels.translate.engineLabel": { zh: "翻译引擎", en: "Engine" },
  "panels.translate.targetLabel": { zh: "目标语言", en: "Target language" },
  "panels.translate.srcLabel": { zh: "原文", en: "Source" },
  "panels.translate.outLabel": { zh: "译文", en: "Translation" },
  "panels.translate.srcPlaceholder": {
    zh: "输入要翻译的文本…",
    en: "Enter the text to translate…",
  },
  "panels.translate.outPlaceholder": {
    zh: "译文会显示在这里",
    en: "The translation appears here",
  },
  "panels.translate.inputStats": {
    zh: "{chars} 字符 · {bytes} 字节",
    en: "{chars} chars · {bytes} bytes",
  },

  // ── 操作按钮 ──
  "panels.translate.translateButton": { zh: "翻译", en: "Translate" },
  "panels.translate.translating": { zh: "翻译中…", en: "Translating…" },
  "panels.translate.shortcutHint": { zh: "Ctrl+Enter 翻译", en: "Ctrl+Enter to translate" },
  "panels.translate.copy": { zh: "复制", en: "Copy" },
  "panels.translate.copied": { zh: "已复制", en: "Copied" },
  "panels.translate.copyFailed": { zh: "复制失败", en: "Copy failed" },
  "panels.translate.replaceSource": { zh: "替换原文", en: "Replace source" },
  "panels.translate.appendSource": { zh: "追加到原文", en: "Append to source" },
  "panels.translate.clear": { zh: "清空", en: "Clear" },

  // ── 结果元信息 / 错误 ──
  "panels.translate.metaChunks": { zh: "{n} 块", en: "{n} chunks" },
  "panels.translate.metaElapsed": { zh: "{ms} ms", en: "{ms} ms" },
  "panels.translate.metaRoute": { zh: "路由 {provider}/{model}", en: "Route {provider}/{model}" },
  "panels.translate.proxyIgnored": {
    zh: "已保存的 HTTP 代理在 0.6.0 不生效，本次请求未走代理",
    en: "The saved HTTP proxy is not applied in 0.6.0; this request bypassed it",
  },
  "panels.translate.errorTitle": { zh: "翻译失败", en: "Translation failed" },
  "panels.translate.engineSwitched": { zh: "已切换到 {engine}", en: "Switched to {engine}" },
  "panels.translate.engineSwitchFailed": {
    zh: "切换引擎失败：{message}",
    en: "Failed to switch engine: {message}",
  },

  // ── 引擎名（listEngines 缺省/英文界面时用） ──
  "panels.translate.engine.google": { zh: "Google 翻译", en: "Google Translate" },
  "panels.translate.engine.deepl": { zh: "DeepL", en: "DeepL" },
  "panels.translate.engine.libre": { zh: "LibreTranslate", en: "LibreTranslate" },
  "panels.translate.engine.local": { zh: "本地模型", en: "Local model" },
  "panels.translate.engine.auxiliary": { zh: "辅助模型", en: "Auxiliary model" },

  // ── 引擎设置（折叠区） ──
  "panels.translate.settings.show": { zh: "引擎设置", en: "Engine settings" },
  "panels.translate.settings.hide": { zh: "收起设置", en: "Hide settings" },
  "panels.translate.cfg.googleInfo": {
    zh: "Google 翻译为免费网页接口，无需密钥或地址。",
    en: "Google Translate is a free web endpoint; no key or URL is required.",
  },
  "panels.translate.cfg.auxiliaryInfo": {
    zh: "使用「模型」面板配置的翻译辅助槽；未配置时回退到默认主模型。",
    en: "Uses the translation auxiliary slot from the Models panel; falls back to the default model.",
  },
  "panels.translate.cfg.openModels": { zh: "打开模型面板", en: "Open Models" },
  "panels.translate.cfg.deeplKey": { zh: "DeepL API Key", en: "DeepL API Key" },
  "panels.translate.cfg.keyPlaceholder": {
    zh: "输入新的 API Key（不会回显已保存的密钥）",
    en: "Enter a new API key (saved keys are never shown)",
  },
  "panels.translate.cfg.keyConfigured": { zh: "已配置 {masked}", en: "Configured {masked}" },
  "panels.translate.cfg.keyConfiguredNoMask": { zh: "已配置", en: "Configured" },
  "panels.translate.cfg.keyMissing": { zh: "未配置", en: "Not configured" },
  "panels.translate.cfg.saveKey": { zh: "保存密钥", en: "Save key" },
  "panels.translate.cfg.clearKey": { zh: "清除密钥", en: "Clear key" },
  "panels.translate.cfg.libreUrl": { zh: "LibreTranslate 地址", en: "LibreTranslate URL" },
  "panels.translate.cfg.libreUrlPlaceholder": {
    zh: "https://libretranslate.example",
    en: "https://libretranslate.example",
  },
  "panels.translate.cfg.localBaseUrl": {
    zh: "本地服务地址（OpenAI 兼容）",
    en: "Local endpoint (OpenAI compatible)",
  },
  "panels.translate.cfg.localBaseUrlPlaceholder": {
    zh: "留空则使用 local-llama 路由",
    en: "Empty uses the local-llama route",
  },
  "panels.translate.cfg.localModel": { zh: "模型", en: "Model" },
  "panels.translate.cfg.localModelPlaceholder": {
    zh: "例如 qwen2.5:7b",
    en: "e.g. qwen2.5:7b",
  },
  "panels.translate.cfg.fetchModels": { zh: "拉取模型", en: "Fetch models" },
  "panels.translate.cfg.fetching": { zh: "拉取中…", en: "Fetching…" },
  "panels.translate.cfg.modelsFetched": { zh: "共 {n} 个模型", en: "{n} models" },
  "panels.translate.cfg.modelsEmpty": {
    zh: "未获取到模型，请检查服务地址",
    en: "No models found; check the endpoint",
  },
  "panels.translate.cfg.save": { zh: "保存", en: "Save" },
  "panels.translate.cfg.saved": { zh: "已保存", en: "Saved" },
  "panels.translate.cfg.saveFailed": { zh: "保存失败：{message}", en: "Failed to save: {message}" },
};
