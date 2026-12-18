// settings-pages/ReportsPage.tsx — 设置 → 报告（契约 §4.2）
//
// 三段：
//   1. 报告地址（report_dir，相对 app_data）+ 绝对路径预览；
//   2. 4 类子报告的「最多报告文件数」（1..200）；
//   统一「保存」整体调 saveReportsConfig（成功/失败走 showToast，非法值内联报错不保存）；
//   3. 插件模式改动记录：pluginListChanges() 列出，未回滚的可经 askConfirm 回滚。

import { useCallback, useEffect, useMemo, useState } from "react";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { ListRow } from "@/components/ui/ListRow";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { showToast } from "@/components/ui/Toast";
import {
  REPORT_CATEGORIES,
  REPORT_DIR_DEFAULT,
  REPORT_KEEP_DEFAULTS,
  REPORT_KEEP_MAX,
  REPORT_KEEP_MIN,
  isValidReportDir,
  joinReportPath,
  loadReportsConfig,
  parseReportKeep,
  saveReportsConfig,
  type ReportCategory,
  type ReportsConfig,
} from "@/lib/reports";
import { getAppDir } from "@/lib/ipc/fs";
import { pluginListChanges } from "@/lib/ipc/plugin-mode";
import { rollbackPluginChange } from "@/lib/plugin-mode";

type KeepDraft = Record<ReportCategory, string>;

const CATEGORY_LABEL_KEY: Record<ReportCategory, string> = {
  "plugin-hot-start": "settings.reports.category.plugin-hot-start",
  "plugin-load-error": "settings.reports.category.plugin-load-error",
  baseline: "settings.reports.category.baseline",
  "plugin-mode-changes": "settings.reports.category.plugin-mode-changes",
};

/** 展示顺序：插件热启动 / 基准测试 / 插件加载错误 / 插件模式改动记录（契约 §4.2）。 */
const KEEP_ROWS: readonly ReportCategory[] = [
  "plugin-hot-start",
  "baseline",
  "plugin-load-error",
  "plugin-mode-changes",
];

interface ModeChangeRecord {
  id: string;
  time?: number;
  path?: string;
  action?: string;
  message?: string;
  decision?: string;
  rolled_back_at?: number | string | null;
}

function toKeepDraft(keep: Record<ReportCategory, number>): KeepDraft {
  const draft = {} as KeepDraft;
  for (const category of REPORT_CATEGORIES) draft[category] = String(keep[category]);
  return draft;
}

/** 解析 plugin_list_changes 返回的 JSON 数组串；非法/解析失败返回空数组。 */
function parseChanges(raw: unknown): ModeChangeRecord[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ModeChangeRecord[] = [];
    for (const item of parsed) {
      if (item !== null && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        if (typeof rec["id"] === "string") out.push(rec as unknown as ModeChangeRecord);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function isRolledBack(rec: ModeChangeRecord): boolean {
  const value = rec.rolled_back_at;
  if (value === undefined || value === null) return false;
  if (typeof value === "number") return value > 0;
  if (typeof value === "string") return value.trim() !== "" && value !== "0";
  return Boolean(value);
}

function formatChangeTime(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "-";
  const d = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

function actionLabel(action: string | undefined, t: (key: string) => string): string {
  switch (action) {
    case undefined:
    case "":
      return "-";
    case "write":
      return t("settings.reports.action.write");
    case "direct":
      return t("settings.reports.action.direct");
    case "rollback":
      return t("settings.reports.action.rollback");
    default:
      return action;
  }
}

export function ReportsPage() {
  const t = useT();

  const [dir, setDir] = useState<string>(REPORT_DIR_DEFAULT);
  const [keepDraft, setKeepDraft] = useState<KeepDraft>(() => toKeepDraft(REPORT_KEEP_DEFAULTS));
  const [appDir, setAppDir] = useState("");
  const [dirError, setDirError] = useState<string | null>(null);
  const [keepErrors, setKeepErrors] = useState<Partial<Record<ReportCategory, string>>>({});
  const [saving, setSaving] = useState(false);

  const [changes, setChanges] = useState<ModeChangeRecord[]>([]);
  const [changesLoaded, setChangesLoaded] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  const refreshChanges = useCallback(async (): Promise<void> => {
    try {
      const raw = await pluginListChanges();
      setChanges(parseChanges(raw));
    } catch {
      setChanges([]);
    } finally {
      setChangesLoaded(true);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const cfg = await loadReportsConfig();
        if (!alive) return;
        setDir(cfg.dir);
        setKeepDraft(toKeepDraft(cfg.keep));
      } catch {
        // loadReportsConfig 自身不抛；兜底保持默认值
      }
    })();
    void (async () => {
      try {
        const base = await getAppDir();
        if (alive && typeof base === "string") setAppDir(base);
      } catch {
        // 取不到 app_data 时预览退化为相对目录
      }
    })();
    void (async () => {
      await refreshChanges();
    })();
    return () => {
      alive = false;
    };
  }, [refreshChanges]);

  const previewPath = useMemo(() => {
    const trimmed = dir.trim();
    if (!isValidReportDir(trimmed)) return "";
    return joinReportPath(appDir, trimmed);
  }, [appDir, dir]);

  const handleSave = async (): Promise<void> => {
    if (saving) return;
    const trimmedDir = dir.trim();
    const nextDirError = isValidReportDir(trimmedDir) ? null : t("settings.reports.dirInvalid");
    const nextKeepErrors: Partial<Record<ReportCategory, string>> = {};
    const nextKeep: Record<ReportCategory, number> = { ...REPORT_KEEP_DEFAULTS };
    for (const category of REPORT_CATEGORIES) {
      const parsed = parseReportKeep(keepDraft[category]);
      if (parsed === null) {
        nextKeepErrors[category] = t("settings.reports.keepInvalid");
      } else {
        nextKeep[category] = parsed;
      }
    }
    setDirError(nextDirError);
    setKeepErrors(nextKeepErrors);
    if (nextDirError !== null || Object.keys(nextKeepErrors).length > 0) return;

    const next: ReportsConfig = { dir: trimmedDir, keep: nextKeep };
    setSaving(true);
    try {
      await saveReportsConfig(next);
      setDir(trimmedDir);
      setKeepDraft(toKeepDraft(nextKeep));
      showToast("success", t("settings.reports.saved"));
    } catch {
      showToast("error", t("settings.reports.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleRollback = async (rec: ModeChangeRecord): Promise<void> => {
    const ok = await askConfirm(
      t("settings.reports.rollbackConfirm", { id: rec.id, path: rec.path ?? "-" })
    );
    if (!ok) return;
    setRollingBackId(rec.id);
    try {
      // 走门面（契约 §3.2 / §4.2）：回滚 + 写 action:"rollback" 报告；失败由门面抛回，这里统一 toast。
      await rollbackPluginChange(rec.id, rec.path);
      showToast("success", t("settings.reports.rolledBackToast", { id: rec.id }));
      await refreshChanges();
    } catch {
      showToast("error", t("settings.reports.rollbackFailed"));
    } finally {
      setRollingBackId(null);
    }
  };

  return (
    <div className="space-y-sp-4" data-testid="reports-page">
      <p className="text-fs-12 text-ink-mute">{t("settings.reports.hint")}</p>

      <Card title={t("settings.reports.dirTitle")} bodyClassName="space-y-sp-2">
        <div id="setting-reports-dir" data-setting-item className="max-w-[560px] space-y-sp-2">
          <label htmlFor="report-dir-input" className="block text-fs-12 text-ink-dim">
            {t("settings.reports.dirLabel")}
          </label>
          <Input
            id="report-dir-input"
            value={dir}
            onChange={(e) => {
              setDir(e.target.value);
              if (dirError !== null) setDirError(null);
            }}
            placeholder={REPORT_DIR_DEFAULT}
            invalid={dirError !== null}
            hint={dirError ?? undefined}
            spellCheck={false}
            autoComplete="off"
          />
          {previewPath !== "" && (
            <p data-testid="reports-dir-preview" className="break-all text-fs-11 text-ink-mute">
              {t("settings.reports.dirPreview", { path: previewPath })}
            </p>
          )}
        </div>
      </Card>

      <Card title={t("settings.reports.keepTitle")} bodyClassName="space-y-sp-3">
        <div id="setting-reports-keep" data-setting-item className="space-y-sp-3">
          <p className="text-fs-11 text-ink-mute">{t("settings.reports.keepHint")}</p>
          {KEEP_ROWS.map((category) => (
            <div key={category} className="max-w-[200px]">
              <label
                htmlFor={`report-keep-${category}`}
                className="mb-sp-1 block text-fs-12 text-ink-dim"
              >
                {t(CATEGORY_LABEL_KEY[category])}
              </label>
              <Input
                id={`report-keep-${category}`}
                type="number"
                min={REPORT_KEEP_MIN}
                max={REPORT_KEEP_MAX}
                step={1}
                value={keepDraft[category]}
                onChange={(e) => {
                  const value = e.target.value;
                  setKeepDraft((prev) => ({ ...prev, [category]: value }));
                  if (keepErrors[category] !== undefined) {
                    setKeepErrors((prev) => {
                      const nextErrors = { ...prev };
                      delete nextErrors[category];
                      return nextErrors;
                    });
                  }
                }}
                invalid={keepErrors[category] !== undefined}
                hint={keepErrors[category]}
              />
            </div>
          ))}
        </div>
      </Card>

      <div className="flex items-center justify-end">
        <Button
          data-testid="reports-save"
          onClick={() => {
            void handleSave();
          }}
          loading={saving}
        >
          {t("settings.save")}
        </Button>
      </div>

      <Card title={t("settings.reports.changesTitle")} bodyClassName="space-y-sp-2">
        <div
          id="setting-reports-changes"
          data-setting-item
          data-testid="reports-changes"
          className="space-y-sp-2"
        >
          {changes.length === 0 ? (
            <EmptyState
              title={t("settings.reports.changesEmpty")}
              description={changesLoaded ? t("settings.reports.changesEmptyHint") : undefined}
            />
          ) : (
            <div className="overflow-hidden rounded-[var(--radius-md)] border border-line">
              {changes.map((rec) => {
                const rolled = isRolledBack(rec);
                return (
                  <div
                    key={rec.id}
                    data-testid="report-change-row"
                    data-change-id={rec.id}
                    data-rolled-back={rolled ? "true" : "false"}
                    className="border-b border-line last:border-b-0"
                  >
                    <ListRow
                      title={
                        <span
                          className={rolled ? "text-ink-mute line-through" : undefined}
                          title={rec.path ?? rec.id}
                        >
                          {rec.path ?? rec.id}
                        </span>
                      }
                      meta={
                        <span className="flex flex-wrap items-center gap-sp-2">
                          <span data-testid="report-change-time">{formatChangeTime(rec.time)}</span>
                          <span data-testid="report-change-action">
                            {actionLabel(rec.action, t)}
                          </span>
                          <Badge tone={rolled ? "neutral" : "blue"}>
                            {rolled
                              ? t("settings.reports.rolledBack")
                              : t("settings.reports.active")}
                          </Badge>
                        </span>
                      }
                      actions={
                        rolled ? undefined : (
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid="report-rollback"
                            loading={rollingBackId === rec.id}
                            onClick={() => {
                              void handleRollback(rec);
                            }}
                          >
                            {t("settings.reports.rollback")}
                          </Button>
                        )
                      }
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
