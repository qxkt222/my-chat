// lib/i18n/v6/draw.ts — 0.6.0 绘图面板（draw）文案分片（FC-15；key 前缀 panels.draw.*，只增不删）。
// 归属：W7-D。zh-CN 默认、en 兜底；与旧 `draw.*`（misc.ts）key 不重叠——旧面板 key 原样保留。
// 接线：`src/lib/i18n/index.ts` 需 `import { drawV6Messages } from "./v6/draw"` 并展开进 translations
// （共享文件，由 W7-A / 收尾 owner 统一合入；面板内 `i18n.ts` 在未注册时自带回退查询，接线前后均可用）。

export const drawV6Messages: Record<string, Record<string, string>> = {
  // ── 标题 / 服务商 ──
  "panels.draw.title": { zh: "绘图", en: "Draw" },
  "panels.draw.subtitle": { zh: "AI 绘图工作区", en: "AI image generation workspace" },
  "panels.draw.provider": { zh: "服务商", en: "Provider" },
  "panels.draw.provider.sdLocal": { zh: "内置 sd-server", en: "Built-in sd-server" },
  "panels.draw.provider.sdwebui": { zh: "SD WebUI", en: "SD WebUI" },
  "panels.draw.provider.comfyui": { zh: "ComfyUI", en: "ComfyUI" },
  "panels.draw.provider.openaiImages": { zh: "OpenAI 兼容出图", en: "OpenAI-compatible images" },
  "panels.draw.provider.desc.sdLocal": {
    zh: "本机 sd-server（stable-diffusion.cpp），由应用托管启动",
    en: "Local sd-server (stable-diffusion.cpp) managed by the app",
  },
  "panels.draw.provider.desc.sdwebui": {
    zh: "Stable Diffusion WebUI（A1111 / Forge），需自行启动",
    en: "Stable Diffusion WebUI (A1111 / Forge), started by you",
  },
  "panels.draw.provider.desc.comfyui": {
    zh: "ComfyUI 节点工作流，需自行启动",
    en: "ComfyUI node workflows, started by you",
  },
  "panels.draw.provider.desc.openaiImages": {
    zh: "OpenAI Images API（/v1/images/generations）",
    en: "OpenAI Images API (/v1/images/generations)",
  },

  // ── 表单 ──
  "panels.draw.prompt": { zh: "提示词", en: "Prompt" },
  "panels.draw.promptPlaceholder": {
    zh: "描述要生成的图片…",
    en: "Describe the image to generate…",
  },
  "panels.draw.negative": { zh: "反向提示词", en: "Negative prompt" },
  "panels.draw.negativePlaceholder": {
    zh: "不希望出现的元素…",
    en: "Elements to avoid…",
  },
  "panels.draw.size": { zh: "尺寸", en: "Size" },
  "panels.draw.steps": { zh: "步数", en: "Steps" },
  "panels.draw.cfg": { zh: "CFG", en: "CFG" },
  "panels.draw.seed": { zh: "种子", en: "Seed" },
  "panels.draw.seedHint": { zh: "-1 = 随机", en: "-1 = random" },
  "panels.draw.sampler": { zh: "采样器", en: "Sampler" },
  "panels.draw.samplerPlaceholder": {
    zh: "如 euler / Euler a / dpmpp_2m",
    en: "e.g. euler / Euler a / dpmpp_2m",
  },
  "panels.draw.model": { zh: "模型（可空）", en: "Model (optional)" },
  "panels.draw.modelPlaceholder": {
    zh: "留空 = 服务默认模型",
    en: "Empty = service default model",
  },
  "panels.draw.modelHint": {
    zh: "ComfyUI 留空 = 工作流内指定；SD WebUI 留空 = 当前 checkpoint",
    en: "ComfyUI: empty = set inside the workflow; SD WebUI: empty = current checkpoint",
  },
  "panels.draw.baseUrl": { zh: "服务地址", en: "Base URL" },
  "panels.draw.baseUrlPlaceholder": {
    zh: "如 http://127.0.0.1:7860",
    en: "e.g. http://127.0.0.1:7860",
  },
  "panels.draw.apiKey": { zh: "API Key（可空）", en: "API key (optional)" },
  "panels.draw.apiKeyPlaceholder": {
    zh: "留空使用已保存的密钥",
    en: "Leave empty to use the saved key",
  },
  "panels.draw.apiKeyConfigured": {
    zh: "已保存密钥 {masked}，留空保持不变",
    en: "Saved key {masked}; leave empty to keep it",
  },
  "panels.draw.apiKeyLocalNote": {
    zh: "密钥只用于 OpenAI 兼容出图，不会发送给本地服务",
    en: "The key is only used for OpenAI-compatible images, never sent to local services",
  },
  "panels.draw.paramsSection": { zh: "生成参数", en: "Parameters" },
  "panels.draw.serviceSection": { zh: "服务设置", en: "Service" },
  "panels.draw.generate": { zh: "生成图片", en: "Generate" },
  "panels.draw.generating": { zh: "生成中…", en: "Generating…" },
  "panels.draw.cancel": { zh: "取消等待", en: "Stop waiting" },

  // ── 表单校验 ──
  "panels.draw.err.promptRequired": { zh: "请填写提示词", en: "Enter a prompt" },
  "panels.draw.err.stepsRange": {
    zh: "步数需为 1–150 的整数",
    en: "Steps must be an integer from 1 to 150",
  },
  "panels.draw.err.cfgRange": {
    zh: "CFG 需在 0–30 之间",
    en: "CFG must be between 0 and 30",
  },
  "panels.draw.err.seedRange": {
    zh: "种子需为 -1 或非负整数",
    en: "Seed must be -1 or a non-negative integer",
  },
  "panels.draw.err.sizeFormat": {
    zh: "尺寸格式应为 宽x高（如 1024x1024）",
    en: "Size must look like WIDTHxHEIGHT (e.g. 1024x1024)",
  },
  "panels.draw.err.baseUrlRequired": { zh: "请填写服务地址", en: "Enter the service base URL" },
  "panels.draw.err.baseUrlFormat": {
    zh: "服务地址需以 http:// 或 https:// 开头",
    en: "Base URL must start with http:// or https://",
  },
  "panels.draw.err.modelTooLong": {
    zh: "模型名过长（最多 200 字）",
    en: "Model name is too long (max 200 characters)",
  },

  // ── 运行期错误 ──
  "panels.draw.err.runtimeNotRunning": {
    zh: "本地 sd-server 未运行，请先启动（或在「模型 → 本地运行时」启动）",
    en: "The local sd-server is not running. Start it first.",
  },
  "panels.draw.err.notConfigured": {
    zh: "尚未配置该服务商（缺少服务地址）",
    en: "This provider is not configured (missing base URL)",
  },
  "panels.draw.err.invalidArgument": { zh: "请求参数无效", en: "Invalid request arguments" },
  "panels.draw.err.invalidImage": {
    zh: "服务返回的内容不是有效图片",
    en: "The service returned no valid image",
  },
  "panels.draw.err.outputDirUnavailable": {
    zh: "无法写入生成图片目录",
    en: "Cannot write to the output directory",
  },
  "panels.draw.err.writeFailed": { zh: "写入图片失败", en: "Failed to write the image" },
  "panels.draw.err.kernelNotReady": {
    zh: "内核未就绪，请稍后重试",
    en: "Kernel is not ready; try again shortly",
  },
  "panels.draw.err.generateFailed": {
    zh: "生成失败：{message}",
    en: "Generation failed: {message}",
  },
  "panels.draw.err.loadFailed": {
    zh: "加载绘图配置失败",
    en: "Failed to load drawing settings",
  },
  "panels.draw.err.historyFailed": { zh: "加载历史失败", en: "Failed to load history" },
  "panels.draw.err.sdFailed": {
    zh: "sd-server 操作失败：{message}",
    en: "sd-server operation failed: {message}",
  },
  "panels.draw.err.noImage": {
    zh: "生成接口未返回图片（检查模型或服务配置）",
    en: "No image returned (check the model or service config)",
  },

  // ── 进度阶段 ──
  "panels.draw.phase.start": { zh: "准备中…", en: "Preparing…" },
  "panels.draw.phase.submitting": { zh: "已提交任务…", en: "Submitting…" },
  "panels.draw.phase.queued": { zh: "排队中…", en: "Queued…" },
  "panels.draw.phase.polling": { zh: "等待结果…", en: "Waiting for result…" },
  "panels.draw.phase.progress": { zh: "生成中…", en: "Generating…" },
  "panels.draw.phase.downloading": { zh: "下载图片…", en: "Downloading…" },
  "panels.draw.phase.saving": { zh: "保存中…", en: "Saving…" },
  "panels.draw.phase.done": { zh: "完成", en: "Done" },
  "panels.draw.phase.error": { zh: "失败", en: "Failed" },
  "panels.draw.phase.unknown": { zh: "处理中…", en: "Working…" },

  // ── 连接测试 ──
  "panels.draw.probe": { zh: "测试连接", en: "Test connection" },
  "panels.draw.probing": { zh: "测试中…", en: "Testing…" },
  "panels.draw.probeOnline": {
    zh: "在线 · {models} 个模型 · {samplers} 个采样器",
    en: "Online · {models} models · {samplers} samplers",
  },
  "panels.draw.probeOnlineNoModels": {
    zh: "在线（未返回模型列表）",
    en: "Online (no model list)",
  },
  "panels.draw.probeOffline": {
    zh: "未连接（服务未启动或地址不可达）",
    en: "Offline (service not running or unreachable)",
  },
  "panels.draw.probeFailed": {
    zh: "连接测试失败：{message}",
    en: "Connection test failed: {message}",
  },

  // ── 内置 sd-server 运行状态 ──
  "panels.draw.sd.title": { zh: "内置 sd-server", en: "Built-in sd-server" },
  "panels.draw.sd.running": { zh: "运行中 · 端口 {port}", en: "Running · port {port}" },
  "panels.draw.sd.stopped": { zh: "未运行", en: "Stopped" },
  "panels.draw.sd.error": { zh: "状态异常：{message}", en: "Error: {message}" },
  "panels.draw.sd.unknown": { zh: "状态未知", en: "Unknown" },
  "panels.draw.sd.start": { zh: "启动 sd-server", en: "Start sd-server" },
  "panels.draw.sd.starting": { zh: "启动中…", en: "Starting…" },
  "panels.draw.sd.stop": { zh: "停止", en: "Stop" },
  "panels.draw.sd.refresh": { zh: "刷新状态", en: "Refresh status" },
  "panels.draw.sd.needModel": {
    zh: "请先在「设置 → 绘图」中配置 sd-server 模型路径",
    en: "Configure the sd-server model path in Settings → Drawing first",
  },
  "panels.draw.sd.hint": {
    zh: "stable-diffusion.cpp 服务由应用托管，出图走 SD WebUI 兼容 API",
    en: "stable-diffusion.cpp server managed by the app; generation uses the SD WebUI API",
  },

  // ── 结果区 ──
  "panels.draw.result.title": { zh: "生成结果", en: "Result" },
  "panels.draw.result.empty": { zh: "生成结果将显示在这里", en: "Generated images appear here" },
  "panels.draw.result.emptyHint": {
    zh: "在左侧填写提示词并点击「生成图片」",
    en: "Fill in a prompt and click Generate",
  },
  "panels.draw.result.progressTitle": { zh: "正在生成", en: "Generating" },
  "panels.draw.result.seed": { zh: "种子 {seed}", en: "Seed {seed}" },
  "panels.draw.result.randomSeed": { zh: "随机种子", en: "Random seed" },
  "panels.draw.result.elapsed": { zh: "耗时 {seconds} 秒", en: "{seconds}s" },
  "panels.draw.result.provider": { zh: "服务商 {provider}", en: "Provider {provider}" },
  "panels.draw.result.size": { zh: "尺寸 {size}", en: "Size {size}" },
  "panels.draw.result.toGallery": { zh: "送入图库", en: "Add to gallery" },
  "panels.draw.result.openInGallery": { zh: "在图库中查看", en: "View in gallery" },
  "panels.draw.result.continueEdit": { zh: "继续编辑", en: "Continue editing" },
  "panels.draw.result.ingesting": { zh: "正在存入图库…", en: "Saving to gallery…" },
  "panels.draw.result.ingested": { zh: "已存入图库", en: "Saved to gallery" },
  "panels.draw.result.ingestedDeduped": {
    zh: "已在图库中（去重）",
    en: "Already in gallery",
  },
  "panels.draw.result.ingestFailed": {
    zh: "存入图库失败：{message}",
    en: "Failed to save to gallery: {message}",
  },
  "panels.draw.result.ingestPending": { zh: "尚未存入图库", en: "Not in gallery yet" },
  "panels.draw.result.imageAlt": { zh: "生成结果 {index}", en: "Generated image {index}" },
  "panels.draw.result.canceled": {
    zh: "已取消等待（服务端可能仍在生成）",
    en: "Stopped waiting (the service may still finish)",
  },
  "panels.draw.result.errorTitle": { zh: "生成失败", en: "Generation failed" },

  // ── 历史（gallery.drawHistory 合并 mychat_draw）──
  "panels.draw.history.title": { zh: "历史", en: "History" },
  "panels.draw.history.count": { zh: "共 {total} 条", en: "{total} total" },
  "panels.draw.history.refresh": { zh: "刷新", en: "Refresh" },
  "panels.draw.history.empty": { zh: "还没有绘图历史", en: "No drawing history yet" },
  "panels.draw.history.error": { zh: "加载历史失败", en: "Failed to load history" },
  "panels.draw.history.retry": { zh: "重试", en: "Retry" },
  "panels.draw.history.originLegacy": { zh: "旧数据", en: "Legacy" },
  "panels.draw.history.originGallery": { zh: "图库", en: "Gallery" },
  "panels.draw.history.continue": { zh: "回填参数", en: "Load parameters" },
  "panels.draw.history.noImage": { zh: "无预览", en: "No preview" },
  "panels.draw.history.partialLoaded": {
    zh: "无法读取完整参数，已回填提示词",
    en: "Full parameters unavailable; prompt loaded",
  },

  // ── 内核降级 ──
  "panels.draw.kernel.connecting": { zh: "等待内核就绪…", en: "Waiting for the kernel…" },
  "panels.draw.kernel.down": {
    zh: "内核不可用，绘图暂不可用",
    en: "Kernel unavailable; drawing is disabled",
  },
  "panels.draw.kernel.degraded": {
    zh: "内核响应较慢，操作可能延迟",
    en: "Kernel is slow; actions may be delayed",
  },
  "panels.draw.kernel.retry": { zh: "重试", en: "Retry" },
  "panels.draw.kernel.retryHint": {
    zh: "内核恢复后会自动重新加载",
    en: "Reloads automatically when the kernel is back",
  },

  // ── 启动加载 ──
  "panels.draw.boot.loading": { zh: "正在加载绘图配置…", en: "Loading drawing settings…" },
  "panels.draw.boot.retry": { zh: "重试", en: "Retry" },
};
