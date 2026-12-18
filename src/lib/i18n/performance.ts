// lib/i18n/performance.ts — 设置「性能诊断」页（performance.* + settings.page.performance）
// 契约见 docs/ops-update-contract.md §2.5：key 列表冻结，PerformancePage 逐项引用。
// 在 lib/i18n/index.ts 里合并进 translations。

export const performanceMessages: Record<string, { zh: string; en: string }> = {
  // ── 页签 / 通用 ──
  "settings.page.performance": { zh: "性能诊断", en: "Performance" },
  "performance.refresh": { zh: "刷新", en: "Refresh" },
  "performance.loading": { zh: "加载中…", en: "Loading…" },
  "performance.loadFailed": { zh: "加载失败", en: "Failed to load" },
  "performance.unavailable": { zh: "当前环境不可用", en: "Not available in this environment" },
  "performance.percent": { zh: "{percent}%", en: "{percent}%" },

  // ── 启动耗时 ──
  "performance.section.startup": { zh: "启动耗时", en: "Startup timing" },
  "performance.startup.total": { zh: "总耗时", en: "Total" },
  "performance.startup.preJs": { zh: "进 JS 前", en: "Before JS" },
  "performance.startup.rustSetup": { zh: "Rust 初始化", en: "Rust setup" },
  "performance.startup.frontend": { zh: "前端", en: "Frontend" },
  "performance.startup.stores": { zh: "Store 加载", en: "Store loads" },
  "performance.startup.empty": { zh: "暂无启动采样数据", en: "No startup samples yet" },
  "performance.startup.hint": {
    zh: "数据取自 chat_errors.log 的 [perf] 采样；重启应用后点「刷新」查看最新一轮。",
    en: "Samples come from [perf] lines in chat_errors.log; restart the app and refresh for the latest run.",
  },

  // ── 包体构成 ──
  "performance.section.bundle": { zh: "包体构成", en: "Bundle breakdown" },
  "performance.bundle.exe": { zh: "可执行文件", en: "Executable" },
  "performance.bundle.resources": { zh: "内置资源", en: "Bundled resources" },
  "performance.bundle.appData": { zh: "应用数据", en: "App data" },
  "performance.bundle.total": { zh: "合计", en: "Total" },

  // ── 可选组件 ──
  "performance.section.components": { zh: "可选组件", en: "Optional components" },
  "performance.component.llama.name": { zh: "llama.cpp 推理运行时", en: "llama.cpp runtime" },
  "performance.component.llama.desc": {
    zh: "本地大语言模型推理服务（llama-server）。",
    en: "Local LLM inference server (llama-server).",
  },
  "performance.component.sdcpp.name": {
    zh: "stable-diffusion.cpp 绘图运行时",
    en: "stable-diffusion.cpp runtime",
  },
  "performance.component.sdcpp.desc": {
    zh: "本地图片生成推理服务（sd-server）。",
    en: "Local image generation server (sd-server).",
  },
  "performance.component.whisper.name": { zh: "Whisper 语音转写", en: "Whisper speech-to-text" },
  "performance.component.whisper.desc": {
    zh: "本地语音转写命令行（whisper-cli），暂无固定下载源，请填写下载地址。",
    en: "Local speech-to-text CLI (whisper-cli); no fixed source yet, enter a download URL.",
  },
  "performance.component.ocr-data.name": {
    zh: "OCR 中文语言包",
    en: "OCR Chinese language data",
  },
  "performance.component.ocr-data.desc": {
    zh: "Tesseract 中文识别数据（chi_sim.traineddata.gz），使用 OCR 时按需下载。",
    en: "Tesseract Chinese recognition data (chi_sim.traineddata.gz), downloaded on demand for OCR.",
  },
  "performance.component.installed": { zh: "已安装", en: "Installed" },
  "performance.component.bundled": { zh: "内置", en: "Bundled" },
  "performance.component.missing": { zh: "未安装", en: "Not installed" },
  "performance.component.install": { zh: "安装", en: "Install" },
  "performance.component.urlLabel": { zh: "下载地址", en: "Download URL" },
  "performance.component.shaLabel": { zh: "SHA-256 校验值", en: "SHA-256 checksum" },
  "performance.component.installing": { zh: "正在安装…", en: "Installing…" },
  "performance.component.installSuccess": {
    zh: "组件「{name}」安装成功",
    en: 'Component "{name}" installed',
  },
  "performance.component.installFailed": {
    zh: "组件「{name}」安装失败：{error}",
    en: 'Failed to install component "{name}": {error}',
  },

  // ── 自动更新 ──
  "performance.section.update": { zh: "自动更新", en: "Updates" },
  "performance.update.current": { zh: "当前版本", en: "Current version" },
  "performance.update.manifestUrl": { zh: "更新清单地址", en: "Update manifest URL" },
  "performance.update.autoCheck": { zh: "启动时自动检查", en: "Auto-check on startup" },
  "performance.update.check": { zh: "检查更新", en: "Check for updates" },
  "performance.update.checking": { zh: "正在检查…", en: "Checking…" },
  "performance.update.upToDate": { zh: "已是最新版本", en: "You are up to date" },
  "performance.update.found": { zh: "发现新版本 {version}", en: "New version {version} available" },
  "performance.update.checkFailed": {
    zh: "检查更新失败：{error}",
    en: "Update check failed: {error}",
  },
  "performance.update.notes": { zh: "更新说明", en: "Release notes" },
  "performance.update.download": { zh: "下载并安装", en: "Download and install" },
  "performance.update.downloading": { zh: "正在下载…", en: "Downloading…" },
  "performance.update.downloaded": { zh: "下载完成", en: "Download complete" },
  "performance.update.downloadFailed": { zh: "下载失败：{error}", en: "Download failed: {error}" },
  "performance.update.install": { zh: "运行安装包", en: "Run installer" },
  "performance.update.installFailed": {
    zh: "启动安装包失败：{error}",
    en: "Failed to launch installer: {error}",
  },
  "performance.update.incremental": { zh: "应用增量更新", en: "Apply incremental update" },
  "performance.update.incrementalHint": {
    zh: "按清单只下载校验值有变化的组件文件。",
    en: "Downloads only component files whose checksum changed.",
  },
  "performance.update.incrementalDone": {
    zh: "增量更新完成：更新 {updated} 个，跳过 {skipped} 个",
    en: "Incremental update complete: {updated} updated, {skipped} skipped",
  },
  "performance.update.incrementalFailed": {
    zh: "增量更新失败：{error}",
    en: "Incremental update failed: {error}",
  },
  "performance.update.save": { zh: "保存", en: "Save" },
  "performance.update.saved": { zh: "已保存", en: "Saved" },
};
