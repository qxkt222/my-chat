// lib/i18n/v6/onboarding.ts — 0.6.0 迁移首启向导与「数据与迁移」共用组件文案分片（FC-15；key 前缀 app.onboarding.*，只增不删）。
// 归属：W8-G。zh-CN 默认、en 兜底；与旧分片无 key 重叠（旧分片无 app.onboarding.* 前缀）。
// 接线：`src/lib/i18n/index.ts` 需登记 onboardingV6Messages（共享文件，由 W8 收尾统一合入；
// `src/app/onboarding/i18n.ts` 在未注册时自带回退查询，接线前后均可用）。

export const onboardingV6Messages: Record<string, { zh: string; en: string }> = {
  // ── 通用 / 遮罩 ──
  "app.onboarding.title": { zh: "数据迁移向导", en: "Data migration wizard" },
  "app.onboarding.overlayTitle": { zh: "欢迎升级到 my-chat 0.6.0", en: "Welcome to my-chat 0.6.0" },
  "app.onboarding.desc": {
    zh: "检测到 0.5.0 旧数据。迁移会把旧数据完整复制到 v6 目录，旧数据保持只读不变。",
    en: "Legacy 0.5.0 data was detected. Migration copies it completely into the v6 directory; the old data stays read-only.",
  },
  "app.onboarding.loading": { zh: "正在检查迁移状态…", en: "Checking migration status…" },
  "app.onboarding.settingsIntro": { zh: "迁移状态与报告", en: "Migration status and report" },
  "app.onboarding.unavailable": {
    zh: "迁移能力当前不可用：{message}",
    en: "Migration is not available right now: {message}",
  },
  "app.onboarding.unavailableNoDetail": {
    zh: "宿主没有返回预检结果",
    en: "The host returned no preflight result",
  },
  "app.onboarding.completedNote": {
    zh: "迁移已完成并通过校验。",
    en: "Migration is complete and verified.",
  },

  // ── 阶段 ──
  "app.onboarding.phase.label": { zh: "迁移阶段", en: "Migration phase" },
  "app.onboarding.phase.none": { zh: "尚未开始", en: "Not started" },
  "app.onboarding.phase.init": { zh: "已初始化", en: "Initialized" },
  "app.onboarding.phase.dumped": { zh: "已导出旧库", en: "Old database dumped" },
  "app.onboarding.phase.collected": { zh: "已收集文件", en: "Files collected" },
  "app.onboarding.phase.converted": { zh: "已转换", en: "Converted" },
  "app.onboarding.phase.verified": { zh: "已校验（待确认）", en: "Verified" },
  "app.onboarding.phase.complete": { zh: "已完成", en: "Complete" },
  "app.onboarding.phase.failed": { zh: "失败", en: "Failed" },
  "app.onboarding.phase.rolled_back": { zh: "已回滚", en: "Rolled back" },

  // ── 盘点 ──
  "app.onboarding.inventory.title": { zh: "旧数据盘点", en: "Legacy data inventory" },
  "app.onboarding.inventory.oldRoot": { zh: "旧数据目录：{path}", en: "Old data root: {path}" },
  "app.onboarding.inventory.sled": {
    zh: "旧库：{trees} 棵树，{keys} 个键",
    en: "Legacy database: {trees} trees, {keys} keys",
  },
  "app.onboarding.inventory.files": {
    zh: "磁盘文件：{files} 个，{bytes}",
    en: "Disk files: {files}, {bytes}",
  },
  "app.onboarding.inventory.space": {
    zh: "磁盘余量：可用 {free}，需要 {required}",
    en: "Disk space: {free} free, {required} required",
  },
  "app.onboarding.inventory.spaceOk": { zh: "空间充足", en: "Enough space" },
  "app.onboarding.inventory.spaceLow": { zh: "空间不足", en: "Not enough space" },
  "app.onboarding.inventory.notOk": {
    zh: "预检未通过：{reason}",
    en: "Preflight failed: {reason}",
  },
  "app.onboarding.inventory.warnings": { zh: "预检告警（{n}）", en: "Preflight warnings ({n})" },
  "app.onboarding.inventory.noOldData": {
    zh: "未发现旧版数据，无需迁移。",
    en: "No legacy data found; nothing to migrate.",
  },
  "app.onboarding.inventory.oldRootMissing": {
    zh: "旧数据目录不存在",
    en: "Old data root does not exist",
  },
  "app.onboarding.inventory.sledMissing": {
    zh: "旧 sled 数据库不存在",
    en: "Legacy sled database is missing",
  },
  "app.onboarding.inventory.sledOpenFailed": {
    zh: "旧 sled 数据库无法打开",
    en: "Legacy sled database cannot be opened",
  },
  "app.onboarding.inventory.spaceInsufficient": {
    zh: "磁盘余量不足",
    en: "Insufficient disk space",
  },

  // ── 进度 ──
  "app.onboarding.progress.title": { zh: "进度", en: "Progress" },
  "app.onboarding.progress.phase": { zh: "阶段：{phase}", en: "Phase: {phase}" },
  "app.onboarding.progress.entity": {
    zh: "{entity}：{done}/{total}",
    en: "{entity}: {done}/{total}",
  },
  "app.onboarding.progress.percent": { zh: "已完成 {percent}%", en: "{percent}% complete" },
  "app.onboarding.progress.waiting": { zh: "等待开始…", en: "Waiting to start…" },

  // ── 报告摘要 ──
  "app.onboarding.report.title": { zh: "迁移报告摘要", en: "Migration report summary" },
  "app.onboarding.report.empty": { zh: "还没有迁移报告。", en: "No migration report yet." },
  "app.onboarding.report.status": { zh: "状态", en: "Status" },
  "app.onboarding.report.status.complete": { zh: "通过", en: "Passed" },
  "app.onboarding.report.status.failed": { zh: "未通过", en: "Failed" },
  "app.onboarding.report.runId": { zh: "运行 ID", en: "Run ID" },
  "app.onboarding.report.time": { zh: "起止时间", en: "Started / finished" },
  "app.onboarding.report.entities": {
    zh: "实体 {n} 项：源 {src}，目标 {dst}，归档 {raw}，跳过 {skipped}",
    en: "{n} entities: source {src}, destination {dst}, archived {raw}, skipped {skipped}",
  },
  "app.onboarding.report.checks": { zh: "校验项", en: "Verification checks" },
  "app.onboarding.report.check.d1": { zh: "D1 覆盖", en: "D1 coverage" },
  "app.onboarding.report.check.d2": { zh: "D2 往返", en: "D2 round-trip" },
  "app.onboarding.report.check.d3": { zh: "D3 字节", en: "D3 bytes" },
  "app.onboarding.report.check.d4": { zh: "D4 会话", en: "D4 sessions" },
  "app.onboarding.report.check.d5": { zh: "D5 秘密", en: "D5 secrets" },
  "app.onboarding.report.check.d6": { zh: "D6 可用", en: "D6 usability" },
  "app.onboarding.report.ok": { zh: "通过", en: "OK" },
  "app.onboarding.report.fail": { zh: "失败", en: "FAIL" },
  "app.onboarding.report.na": { zh: "未执行", en: "N/A" },
  "app.onboarding.report.secrets": {
    zh: "秘密：{entries} 条，锁定 {locked}，明文泄漏 {leaks}",
    en: "Secrets: {entries}, locked {locked}, plaintext leaks {leaks}",
  },
  "app.onboarding.report.files": {
    zh: "文件：清单 {manifest}，拷贝 {copied}，校验 {verified}，不一致 {mismatches}",
    en: "Files: manifest {manifest}, copied {copied}, verified {verified}, mismatches {mismatches}",
  },
  "app.onboarding.report.failures": { zh: "失败项（{n}）", en: "Failures ({n})" },
  "app.onboarding.report.warnings": { zh: "告警（{n}）", en: "Warnings ({n})" },
  "app.onboarding.report.loadError": {
    zh: "读取报告失败：{message}",
    en: "Failed to read report: {message}",
  },
  "app.onboarding.report.entityHeader.entity": { zh: "实体", en: "Entity" },
  "app.onboarding.report.entityHeader.src": { zh: "源", en: "Src" },
  "app.onboarding.report.entityHeader.dst": { zh: "目标", en: "Dst" },
  "app.onboarding.report.entityHeader.raw": { zh: "归档", en: "Raw" },
  "app.onboarding.report.entityHeader.skipped": { zh: "跳过", en: "Skipped" },

  // ── 按钮与提示 ──
  "app.onboarding.action.start": { zh: "开始迁移", en: "Start migration" },
  "app.onboarding.action.resume": { zh: "继续迁移", en: "Resume migration" },
  "app.onboarding.action.retry": { zh: "重试", en: "Retry" },
  "app.onboarding.action.review": { zh: "回看", en: "Review" },
  "app.onboarding.action.rollback": { zh: "回滚", en: "Roll back" },
  "app.onboarding.action.retryCheck": { zh: "重新检查", en: "Check again" },
  "app.onboarding.action.continue": { zh: "进入应用", en: "Enter the app" },
  "app.onboarding.hint.start": {
    zh: "依次导出旧库、收集文件、登记浏览器数据、转换并校验。",
    en: "Dumps the legacy database, collects files, registers browser data, converts and verifies.",
  },
  "app.onboarding.hint.retry": {
    zh: "重新运行转换（v6_run）；成功后自动校验。",
    en: "Re-runs conversion (v6_run); verification follows on success.",
  },
  "app.onboarding.hint.review": {
    zh: "重新校验并刷新迁移报告（v6_verify）。",
    en: "Re-runs verification and refreshes the report (v6_verify).",
  },
  "app.onboarding.hint.rollback": {
    zh: "把 v6 目录改名备份并回到旧版；旧数据不会被改动。",
    en: "Renames the v6 directory and returns to the previous version; old data is untouched.",
  },
  "app.onboarding.running": { zh: "正在执行：{stage}…", en: "Running: {stage}…" },
  "app.onboarding.stage.preflight": { zh: "预检", en: "Preflight" },
  "app.onboarding.stage.dump": { zh: "导出旧库", en: "Dump legacy database" },
  "app.onboarding.stage.collect": { zh: "收集文件", en: "Collect files" },
  "app.onboarding.stage.registerLs": { zh: "登记浏览器数据", en: "Register browser data" },
  "app.onboarding.stage.run": { zh: "转换", en: "Convert" },
  "app.onboarding.stage.verify": { zh: "校验", en: "Verify" },
  "app.onboarding.stage.rollback": { zh: "回滚", en: "Roll back" },
  "app.onboarding.error.title": { zh: "迁移操作失败", en: "Migration action failed" },
  "app.onboarding.error.done": { zh: "迁移失败", en: "Migration failed" },
  "app.onboarding.error.unknown": { zh: "未知错误", en: "Unknown error" },
  "app.onboarding.rollbackConfirm": {
    zh: "确认回滚？v6 目录会被改名保留，旧数据不受影响。",
    en: "Roll back? The v6 directory is renamed and kept; old data is untouched.",
  },
  "app.onboarding.rollbackDone": { zh: "已回滚：{to}", en: "Rolled back to {to}" },
  "app.onboarding.rollbackConfirmYes": { zh: "确认回滚", en: "Confirm rollback" },
  "app.onboarding.rollbackConfirmNo": { zh: "取消", en: "Cancel" },
  "app.onboarding.verifyNote": {
    zh: "报告已刷新（v6_verify）",
    en: "Report refreshed (v6_verify)",
  },
  "app.onboarding.legacyStage.done": { zh: "迁移完成", en: "Migration complete" },
};
