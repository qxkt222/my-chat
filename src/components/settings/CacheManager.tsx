import { TrendingUp, Trash2 } from "lucide-react";
import clsx from "clsx";
import { useCacheStatsStore } from "@/stores/useCacheStatsStore";
import { useT } from "@/lib/i18n";
import { askConfirm } from "@/components/ui/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";

/** DeepSeek 缓存诊断面板:平均命中率 + 最近趋势 + 结构提示(验证三段式优化) */
export function CacheManager() {
  const t = useT();
  const store = useCacheStatsStore();
  const avg = store.avgRate();
  const recent = store.records.slice(-20);

  const clearRecords = async () => {
    if (!(await askConfirm("确定清空全部缓存命中率记录？此操作不可撤销。"))) return;
    store.clear();
  };

  return (
    <div className="space-y-sp-4">
      <div className="flex flex-wrap items-center gap-sp-2">
        <TrendingUp className="h-4 w-4 text-blue-500" />
        <span className="text-fs-15 font-semibold text-ink">{t("cache.title")}</span>
        <span className="text-fs-11 text-ink-mute">{t("cache.subtitle")}</span>
        <div className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          icon={<Trash2 className="h-3.5 w-3.5" />}
          onClick={() => void clearRecords()}
        >
          {t("cache.clear")}
        </Button>
      </div>

      {/* 平均命中率大数字 */}
      <div className="rounded-[var(--radius-lg)] border border-blue-200 bg-blue-50 p-sp-5 text-center">
        <div className="text-fs-24 font-bold text-blue-600">{avg == null ? "—" : `${avg}%`}</div>
        <div className="mt-sp-1 text-fs-11 text-ink-mute">
          {avg == null ? t("cache.noData") : t("cache.avg", { n: store.records.length })}
        </div>
      </div>

      {/* 最近 20 次趋势 */}
      <div>
        <div className="mb-sp-1 text-fs-11 uppercase tracking-[0.6px] text-ink-mute">
          {t("cache.trend")}
        </div>
        {recent.length === 0 ? (
          <EmptyState
            icon={<TrendingUp className="h-6 w-6" />}
            title={t("cache.noData")}
            description="发几条消息后会自动记录缓存命中率"
          />
        ) : (
          <div className="space-y-sp-1">
            {recent.map((r, i) => {
              const rate = Math.round((r.hit / (r.hit + r.miss)) * 100);
              return (
                <div key={`${r.ts}-${i}`} className="flex items-center gap-sp-2 text-fs-11">
                  <span className="w-24 shrink-0 truncate text-ink-mute">{r.model}</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
                    <div
                      className={clsx(
                        "h-full rounded-full",
                        rate >= 80 ? "bg-success" : rate >= 50 ? "bg-warning" : "bg-danger"
                      )}
                      style={{ width: `${rate}%` }}
                    />
                  </div>
                  <Badge
                    tone={rate >= 80 ? "success" : rate >= 50 ? "warning" : "danger"}
                    className="w-12 justify-center"
                  >
                    {rate}%
                  </Badge>
                  <span className="w-24 shrink-0 text-right text-ink-mute">
                    {new Date(r.ts).toLocaleTimeString("zh-CN", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 结构提示 */}
      <div className="space-y-sp-1 rounded-[var(--radius-md)] border border-line bg-surface-2/40 p-sp-3 text-fs-11 text-ink-mute">
        <div className="font-medium text-ink">{t("cache.tipsTitle")}</div>
        <p>• {t("cache.tip1")}</p>
        <p>• {t("cache.tip2")}</p>
        <p>• {t("cache.tip3")}</p>
      </div>
    </div>
  );
}
