// panels/rss/index.tsx — 阅读面板（W9-A 真实实现；替换 W3-C 占位）。
// 三栏：左（全部/未读/收藏/稍后读/标签 + 订阅源带未读数 + OPML + 今日摘要）/ 中（虚拟化条目列表，已读置灰）/
// 右（阅读视图：标题/来源/作者/时间/净化正文 + 动作条：收藏/稍后读/AI 摘要/翻译/存笔记/存知识库/打开原文）。
// 数据面只经 kernel.rpc：`rss` ns + 跨 ns（notes/create 存笔记、notes/aiAction 辅助模型摘要、translate/translate、
// knowledge/* 存知识库）。HTML 渲染前经 ./sanitize.ts 客户端白名单重建（不使用 innerHTML）。
// 导入：host.dialog.openFile + host.fs.readText → rss/importOpml；导出：rss/exportOpml → 写 host.fs
// （v6/files/exports/rss/）+ host.clipboard（宿主无保存对话框：见报告「缺口」）。消息分片 src/lib/i18n/v6/rss.ts。
import type { ReactNode } from "react";
import clsx from "clsx";
import type { PanelProps } from "../types";
import { useRssController } from "./useRss";
import { RssSidebar } from "./RssSidebar";
import { RssListPane } from "./RssListPane";
import { RssReadingPane } from "./RssReadingPane";
import css from "./rss.module.css";

export default function RssPanel(props: PanelProps): ReactNode {
  const c = useRssController(props);
  const t = c.t;

  if (c.kernelState !== "ready") {
    return (
      <div className={css.panel} data-panel="rss" data-testid="panel-rss">
        <header className={css.topbar}>
          <div className={css.titleBlock}>
            <h2 className={css.title}>{t("panel.rss.title")}</h2>
            <p className={css.subtitle}>{t("panel.rss.subtitle")}</p>
          </div>
        </header>
        <div
          className={css.kernelNotice}
          role="status"
          data-testid="rss-kernel-not-ready"
          data-state={c.kernelState}
        >
          <strong className={css.stateTitle}>{t("panel.rss.kernel.notReady")}</strong>
          <span className={css.stateDesc}>{t("panel.rss.kernel.notReadyHint")}</span>
          <span className={clsx(css.sideHint)}>
            {t("panel.rss.kernel.state", { state: c.kernelState })}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={css.panel} data-panel="rss" data-testid="panel-rss">
      <header className={css.topbar}>
        <div className={css.titleBlock}>
          <h2 className={css.title}>{t("panel.rss.title")}</h2>
          <p className={css.subtitle}>{t("panel.rss.subtitle")}</p>
        </div>
        <input
          className={css.searchInput}
          type="search"
          data-testid="rss-search"
          aria-label={t("panel.rss.search.label")}
          placeholder={t("panel.rss.search.placeholder")}
          value={c.queryInput}
          onChange={(e) => c.changeQuery(e.target.value)}
        />
        <div className={css.topActions}>
          <label className={css.checkLabel}>
            <input
              type="checkbox"
              data-testid="rss-digest-ai"
              checked={c.digestAi}
              onChange={(e) => c.setDigestAi(e.target.checked)}
            />
            {t("panel.rss.digest.useAi")}
          </label>
          <button
            type="button"
            className={css.primaryButton}
            data-testid="rss-digest-generate"
            disabled={c.busy !== null}
            onClick={() => {
              void c.generateDigest();
            }}
          >
            {t("panel.rss.action.generateDigest")}
          </button>
          <button
            type="button"
            className={css.smallButton}
            data-testid="rss-refresh-all"
            disabled={c.busy !== null}
            onClick={() => c.refreshAll()}
          >
            {t("panel.rss.action.refreshAll")}
          </button>
        </div>
      </header>

      {c.notice !== null && (
        <div
          className={clsx(css.notice, c.notice.kind === "error" && css.noticeError)}
          role={c.notice.kind === "error" ? "alert" : "status"}
          data-testid="rss-notice"
          data-kind={c.notice.kind}
        >
          <span className={css.noticeText}>{c.notice.text}</span>
          <button
            type="button"
            className={css.linkButton}
            data-testid="rss-notice-dismiss"
            aria-label={t("panel.rss.action.dismiss")}
            onClick={() => c.dismissNotice()}
          >
            ×
          </button>
        </div>
      )}

      <div className={css.columns}>
        <RssSidebar c={c} t={t} />
        <RssListPane c={c} t={t} />
        <RssReadingPane c={c} t={t} navigate={props.navigate} />
      </div>
    </div>
  );
}
