// 子体运行卡片：运行中显示状态，完成后可展开看产出。
//
// 「你看不见子体」是这个功能的设计前提，所以默认只显示一行状态；展开是
// 显式动作，用来查问题（对应需求里的「可展开详查」）。

import { useState } from "react";
import type { WorkerRunRecord } from "@/types";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** 毫秒 → 人读耗时：不足 1 秒用 ms，否则保留一位小数的秒。 */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function WorkerRunCard({ record }: { record: WorkerRunRecord }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  /** 同一时刻只展开一条工具明细，避免卡片被撑长。 */
  const [openTool, setOpenTool] = useState<string | null>(null);

  const label = (() => {
    if (record.phase === "running") return t("team.workerRunning");
    switch (record.status?.kind) {
      case "success":
        return t("team.workerSuccess");
      case "partial":
        return t("team.workerPartial");
      case "failed":
        return t("team.workerFailed");
      default:
        return t("team.workerSuccess");
    }
  })();

  const tone =
    record.phase === "running"
      ? "border-primary/40 bg-primary/5"
      : record.status?.kind === "failed"
        ? "border-destructive/40 bg-destructive/5"
        : record.status?.kind === "partial"
          ? "border-amber-500/40 bg-amber-500/5"
          : "border-border bg-muted/30";

  const tools = record.tools ?? [];
  // 运行中只有「最后一条没有结论」的工具才脉冲，避免历史条目乱闪。
  const lastPendingIndex = (() => {
    for (let i = tools.length - 1; i >= 0; i--) {
      if (tools[i]?.ok === undefined) return i;
    }
    return -1;
  })();

  return (
    <div className={cn("rounded-md border text-xs", tone)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={open ? t("team.collapseDetail") : t("team.expandDetail")}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        <span
          className={cn(
            "inline-block h-1.5 w-1.5 rounded-full",
            record.phase === "running"
              ? "bg-primary animate-pulse"
              : record.status?.kind === "failed"
                ? "bg-destructive"
                : record.status?.kind === "partial"
                  ? "bg-amber-500"
                  : "bg-emerald-500"
          )}
        />
        <span className="font-medium">{record.name}</span>
        <span className="text-muted-foreground">{label}</span>
        {record.steps !== undefined && (
          <span className="ml-auto text-muted-foreground">
            {t("team.steps", { n: record.steps })}
          </span>
        )}
        {record.tokens !== undefined && (
          <span className="text-muted-foreground">{t("team.tokens", { n: record.tokens })}</span>
        )}
        <span className="text-muted-foreground">{open ? "▾" : "▸"}</span>
      </button>

      {open && (
        <div className="space-y-2 border-t border-border/60 px-3 py-2">
          <div>
            <div className="mb-1 font-medium text-muted-foreground">{t("team.task")}</div>
            <div className="whitespace-pre-wrap break-words">{record.task}</div>
          </div>
          {record.status?.kind === "partial" && record.status.missing.length > 0 && (
            <div className="text-amber-600 dark:text-amber-400">
              {t("team.missing", { items: record.status.missing.join("、") })}
            </div>
          )}
          {record.status?.kind === "failed" && (
            <div className="text-destructive">{record.status.error}</div>
          )}
          {tools.length > 0 && (
            <div>
              <div className="mb-1 font-medium text-muted-foreground">{t("team.execution")}</div>
              <div className="max-h-48 space-y-1 overflow-y-auto">
                {tools.map((tool, i) => {
                  const pending = tool.ok === undefined;
                  const expanded = openTool === tool.id;
                  return (
                    <div key={tool.id} className="rounded border border-border/50">
                      <button
                        type="button"
                        onClick={() => setOpenTool(expanded ? null : tool.id)}
                        className="flex w-full items-center gap-2 px-2 py-1 text-left"
                      >
                        <span
                          data-tool-status={
                            tool.ok === true ? "ok" : tool.ok === false ? "fail" : "pending"
                          }
                          className={cn(
                            "inline-block h-1.5 w-1.5 shrink-0 rounded-full",
                            tool.ok === true
                              ? "bg-emerald-500"
                              : tool.ok === false
                                ? "bg-destructive"
                                : "bg-muted-foreground",
                            pending && record.phase === "running" && i === lastPendingIndex
                              ? "animate-pulse"
                              : undefined
                          )}
                        />
                        <span className="truncate font-mono">{tool.tool}</span>
                        <span className="ml-auto shrink-0 text-muted-foreground">
                          {tool.durationMs !== undefined
                            ? formatDuration(tool.durationMs)
                            : pending
                              ? t("team.toolPending")
                              : ""}
                        </span>
                        <span className="text-muted-foreground">{expanded ? "▾" : "▸"}</span>
                      </button>
                      {expanded && (
                        <div className="space-y-1 border-t border-border/60 px-2 py-1">
                          {tool.argsPreview && (
                            <div>
                              <div className="text-muted-foreground">{t("team.toolArgs")}</div>
                              <div className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px]">
                                {tool.argsPreview}
                              </div>
                            </div>
                          )}
                          {tool.resultPreview && (
                            <div>
                              <div className="text-muted-foreground">{t("team.toolResult")}</div>
                              <div className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px]">
                                {tool.resultPreview}
                              </div>
                            </div>
                          )}
                          {tool.ok === false && (
                            <div className="text-destructive">{t("team.toolFailed")}</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {record.summary && (
            <div>
              <div className="mb-1 font-medium text-muted-foreground">{t("team.summary")}</div>
              <div className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words">
                {record.summary}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
